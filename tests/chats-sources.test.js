// Contract 5.15, chats.source and chats.artefact: the bytes and text behind a citation or a file card.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createSources} from '../hub/chat-sources.js'
import {createIsolation} from '../hub/engine-isolation.js'

const account = 'account_1',
  machine = 'machine_1'
const requester = {kind: 'coordinator', id: machine, account: {id: account, standing: 'owner'}, origin: 'none', machine}
const row = (kind, id, body, more = {}) => ({
  kind,
  id,
  revision: 1,
  title: 'Title of ' + id,
  account,
  universe: 'none',
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  status: 'known',
  body,
  ...more
})

function world({origins = {}, rows = {}, older = {}, kept = {}, port} = {}) {
  const view = {
    row: (table, id) => rows[id] ?? null,
    receipt: id => kept[id]?.receipt ?? null,
    steps: run => Object.values(kept).flatMap(k => (k.receipt.run === run ? [{index: 0, data: k.data.id}] : [])),
    text: id => Object.values(kept).find(k => k.data.id === id)?.data ?? null
  }
  const calls = []
  const sources = createSources({
    history: {sees: () => true, origin: (_view, _who, {id}) => origins[id] ?? null},
    products: {
      item: (_view, {id}) => rows[id] ?? null,
      at: (_view, {id, revision}) => (revision === rows[id]?.revision ? rows[id] : (older[`${id}@${revision}`] ?? null))
    },
    isolation: createIsolation({access: {rights: () => ({})}}),
    artefact: port && (ask => (calls.push(ask), port(ask)))
  })
  const ask = (name, id, more = {}) =>
    sources[name](view, requester, {chat: 'chat_1', turn: 'turn_1', id, ...more}, [machine])
  return {ask, calls}
}

const citation = (kind, id, revision = 1) => ({
  kind: 'citation',
  reference: {kind, id, revision},
  at: null,
  receipt: 'r'
})
const artefact = more => ({
  kind: 'artefact',
  run: 'run_1',
  launch: 'launch_1',
  file: null,
  name: 'out/a.md',
  sha: 'sha256:a',
  machine: 'machine_2',
  ...more
})

test('a source at an older revision, one that was withdrawn, one that changed, a file through a double of the port artefact and without it, a range at the end. No model call and no card in any of them', async () => {
  const w = world({
    origins: {
      older: citation('note', 'note_1', 1),
      gone: citation('note', 'note_2'),
      changed: citation('note', 'note_3', 1),
      range: citation('note', 'note_1', 2),
      machine: artefact()
    },
    rows: {
      note_1: row('note', 'note_1', {text: 'second words'}, {revision: 2}),
      note_2: row('note', 'note_2', {text: ''}, {status: 'deleted'}),
      note_3: row('note', 'note_3', {text: 'new'}, {revision: 2})
    },
    older: {'note_1@1': {body: {text: 'first words'}, revision: 1}},
    port: async () => ({ok: true, mime: 'text/markdown', length: 5, bytes: Buffer.from('hello')})
  })
  const older = await w.ask('source', 'older')
  assert.deepEqual([older.state, older.text, older.newest, older.title], ['ok', 'first words', 2, 'Title of note_1'])
  const gone = await w.ask('source', 'gone')
  assert.deepEqual([gone.state, gone.title, gone.text], ['revoked', null, null])
  const changed = await w.ask('source', 'changed')
  assert.deepEqual([changed.state, changed.text, changed.newest], ['changed', null, 2])
  const range = await w.ask('source', 'range', {from: 7, to: 100})
  assert.deepEqual([range.state, range.text, range.from, range.to, range.length], ['ok', 'words', 7, 12, 12])

  const file = await w.ask('artefact', 'machine')
  assert.deepEqual([file.state, file.mime, file.name, file.from, file.to], ['ok', 'text/markdown', 'a.md', 0, 5])
  assert.equal(Buffer.from(file.bytes, 'base64url').toString(), 'hello')

  const without = world({origins: {machine: artefact()}})
  assert.equal((await without.ask('artefact', 'machine')).state, 'offline')
})

test('a file of another machine is one bounded read, no model call', async () => {
  const w = world({
    origins: {machine: artefact()},
    port: async () => ({ok: true, mime: 'text/plain', length: 1_000_000, bytes: Buffer.alloc(400_000, 'a')})
  })
  const found = await w.ask('artefact', 'machine', {from: 100})
  assert.equal(w.calls.length, 1)
  assert.deepEqual(w.calls[0], {
    machine: 'machine_2',
    run: 'run_1',
    launch: 'launch_1',
    name: 'out/a.md',
    sha: 'sha256:a',
    from: 100,
    to: 100 + 262_144
  })
  assert.deepEqual([found.from, found.to, Buffer.from(found.bytes, 'base64url').length], [100, 100 + 262_144, 262_144])
})

test('a machine that says the file differs shows nothing of it', async () => {
  const w = world({origins: {machine: artefact()}, port: async () => ({ok: false, code: 'changed'})})
  const found = await w.ask('artefact', 'machine')
  assert.deepEqual([found.state, found.bytes, found.text], ['changed', null, null])
})

test('a citation into another account is not_found with no title and no content', async () => {
  const w = world({
    origins: {other: citation('note', 'note_1')},
    rows: {note_1: row('note', 'note_1', {text: 'private'}, {account: 'account_2'})}
  })
  const found = await w.ask('source', 'other')
  assert.deepEqual([found.state, found.title, found.text, found.name], ['not_found', null, null, null])
})

test('a web source gives the text that was kept with its receipt and the address by its host', async () => {
  const w = world({
    origins: {web: {kind: 'citation', reference: null, at: null, receipt: 'rcpt_1'}},
    kept: {
      rcpt_1: {
        receipt: {id: 'rcpt_1', run: 'run_1', step: 0, target: {kind: 'address', id: 'https://example.test/a?b=c'}},
        data: {
          id: 'text_1',
          text: JSON.stringify([{value: {text: 'the page'}, source: {id: 'https://example.test/a?b=c'}}])
        }
      }
    }
  })
  const found = await w.ask('source', 'web')
  assert.deepEqual([found.state, found.title, found.text, found.mime], ['ok', 'example.test', 'the page', 'text/plain'])
})

test('a file that a step wrote is read from its row without the port: ok, changed with newest, revoked, and not_found for the file of an OLD turn', async () => {
  const written = (id, more) => artefact({launch: null, run: 'run_1', file: {id, revision: 1}, name: 'a.md', ...more})
  const w = world({
    origins: {
      ok: written('file_1'),
      changed: written('file_2'),
      revoked: written('file_3'),
      old: artefact({run: null, launch: null, file: null})
    },
    rows: {
      file_1: row('file', 'file_1', {chat: 'chat_1', name: 'a.md', text: 'kept text'}),
      file_2: row('file', 'file_2', {chat: 'chat_1', name: 'a.md', text: 'newer'}, {revision: 3})
    },
    port: async () => assert.fail('the port was asked')
  })
  const ok = await w.ask('artefact', 'ok')
  assert.deepEqual([ok.state, ok.text, ok.mime, ok.name], ['ok', 'kept text', 'text/markdown', 'a.md'])
  const changed = await w.ask('artefact', 'changed')
  assert.deepEqual([changed.state, changed.text, changed.newest], ['changed', null, 3])
  assert.equal((await w.ask('artefact', 'revoked')).state, 'revoked')
  assert.equal((await w.ask('artefact', 'old')).state, 'not_found')
  assert.equal(w.calls.length, 0)
})
