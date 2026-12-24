// Contract 5.12, TRANSCRIPT: one queue over the recordings of a host, over a real host in a temporary folder.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createTranscripts, speechDoors, transcriptsOf} from '../../hub/note-transcripts.js'
import {textSha} from '../../hub/workspace-import.js'
import {notesWorld, wav} from '../support/notes-world.js'

// An engine that records what it was asked and answers with what the test says.
function engine({local = true, answer = () => ({segments: [{from: 0, to: 2, text: 'heard'}], none: false})} = {}) {
  const calls = []
  return {
    id: local ? 'mac' : 'far',
    version: '1',
    local,
    calls,
    available: () => true,
    run: async asked => {
      calls.push({file: asked.file.file, language: asked.language, from: asked.from, signal: asked.signal})
      return answer(asked, calls.length)
    }
  }
}
// A run that ends when the test says so.
function held() {
  let end
  const promise = new Promise((resolve, reject) => {
    end = {resolve, reject}
  })
  return {promise, ...end}
}
// Waits until the queue has asked the engine.
async function asked(fake, times = 1) {
  while (fake.calls.length < times) await new Promise(done => setImmediate(done))
}
const queueOf = world =>
  createTranscripts({
    workspace: world.host.workspace,
    view: world.host.view,
    uploads: world.host.uploads,
    engines: null,
    clock: world.clock
  })
const speech = (world, file) => world.row('media', file).body.speech
const said = (world, file) => world.row('media', file).body.transcript

async function recorded(t) {
  const world = await notesWorld(t)
  await world.addNote('n1')
  return world
}

test('finish of a recording by the uploads of a host runs one job where a local engine was set, also where it is set after the finish or after a restart. With none it is unsupported. An import and a plain file start none', async t => {
  const world = await recorded(t),
    fake = engine()
  const queue = transcriptsOf(world.host)
  assert.equal(transcriptsOf(world.host), queue)
  queue.engines([fake])
  const before = await world.sendFile('n1', {bytes: wav('a')})
  await queue.idle()
  assert.equal(speech(world, before).state, 'ready')
  assert.equal(said(world, before), 'heard')
  assert.equal(fake.calls.length, 1)

  // Set after the finish, as after a restart: the row has waited as queued.
  const late = await recorded(t),
    file = await late.sendFile('n1')
  assert.equal(speech(late, file).state, 'queued')
  const after = queueOf(late),
    second = engine()
  after.engines([second])
  await after.idle()
  assert.equal(said(late, file), 'heard')
  assert.equal(second.calls.length, 1)

  // With no local engine it is unsupported, and runs once one is there.
  const none = await recorded(t),
    waiting = await none.sendFile('n1'),
    without = queueOf(none)
  without.engines([])
  await without.idle()
  assert.equal(speech(none, waiting).state, 'unsupported')
  const third = engine()
  without.engines([third])
  await without.idle()
  assert.equal(speech(none, waiting).state, 'ready')
  assert.equal(third.calls.length, 1)

  // An import brings a media row of its own, and a plain file has no key speech.
  const plain = await world.sendFile('n1', {bytes: wav('b'), sound: null})
  const row = world.row('media', before)
  const {speech: _, ...body} = row.body
  await world.put({table: 'media', id: 'imported', value: {...row, id: 'imported', body}})
  queue.resume()
  await queue.idle()
  assert.equal(speech(world, plain), undefined)
  assert.equal(speech(world, 'imported'), undefined)
  assert.equal(fake.calls.length, 1)
})

test('one key, one job: a repeat, a restart in the middle and two devices give one. The engine is asked again only from the last segment', async t => {
  const world = await recorded(t),
    run = held(),
    fake = engine({answer: () => run.promise})
  const queue = queueOf(world)
  queue.engines([fake])
  const file = await world.sendFile('n1')
  queue.resume()
  await asked(fake)
  await Promise.all([queue.request(file, {}), queue.request(file, {})])
  run.resolve({segments: [{from: 0, to: 2, text: 'one'}], none: false})
  await queue.idle()
  await queue.request(file, {})
  queue.resume()
  await queue.idle()
  assert.equal(fake.calls.length, 1)
  assert.equal(said(world, file), 'one')

  // A process that ended after the first segment left the row running.
  const key = speech(world, file).key
  const cut = await world.sendFile('n1', {bytes: wav('cut')})
  await world.host.workspace.transcribed({
    file: cut,
    key: null,
    engine: 'mac',
    language: null,
    state: 'running',
    segments: []
  })
  const rest = engine({answer: () => ({segments: [], none: false})})
  const again = queueOf(world)
  again.engines([rest])
  await again.idle()
  const cutKey = speech(world, cut).key
  assert.notEqual(cutKey, key)
  await world.host.workspace.transcribed({
    file: cut,
    key: cutKey,
    engine: 'mac',
    language: null,
    state: 'running',
    segments: [{from: 0, to: 7, text: 'kept'}]
  })
  again.resume()
  await again.idle()
  assert.equal(rest.calls.at(-1).from, 7)
  assert.equal(speech(world, cut).state, 'ready')
  assert.deepEqual(speech(world, cut).segments, [{from: 0, to: 7, text: 'kept'}])

  // A finished key runs again only when that is asked.
  await again.request(file, {again: true})
  await again.idle()
  assert.equal(rest.calls.at(-1).from, 0)
})

test('none, failed, cancelled and a result after a person’s edit, which is a proposal', async t => {
  const world = await recorded(t)
  const queue = queueOf(world)
  let answer = () => ({segments: [], none: true})
  const fake = engine({answer: () => answer()})
  queue.engines([fake])
  const silent = await world.sendFile('n1', {bytes: wav('silent')})
  queue.resume()
  await queue.idle()
  assert.equal(speech(world, silent).state, 'none')
  assert.equal(said(world, silent), null)

  answer = () => {
    throw Error('engine broke')
  }
  const broken = await world.sendFile('n1', {bytes: wav('broken')})
  queue.resume()
  await queue.idle()
  assert.equal(speech(world, broken).state, 'failed')

  const slow = held()
  answer = () => slow.promise
  const stopped = await world.sendFile('n1', {bytes: wav('stopped')})
  queue.resume()
  await asked(fake, 3)
  await queue.cancel(stopped)
  assert.equal(fake.calls[2].signal.aborted, true)
  slow.resolve({segments: [{from: 0, to: 1, text: 'late'}], none: false})
  await queue.idle()
  assert.equal(speech(world, stopped).state, 'cancelled')
  assert.equal(said(world, stopped), null)

  const open = held()
  answer = () => open.promise
  const mine = await world.sendFile('n1', {bytes: wav('mine')})
  queue.resume()
  await asked(fake, 4)
  const typed = await queue.edited(mine, {base: null, text: 'My words'})
  assert.equal(typed.ok, true)
  open.resolve({segments: [{from: 0, to: 1, text: 'engine words'}], none: false})
  await queue.idle()
  assert.equal(said(world, mine), 'My words')
  assert.equal(speech(world, mine).source, 'person')
  const state = await queue.state(mine)
  assert.equal(state.proposal.text, 'engine words')
})

test('an edit of the transcript on an older text is held, and accept keeps one of the two', async t => {
  const world = await recorded(t),
    queue = queueOf(world),
    fake = engine()
  queue.engines([fake])
  const file = await world.sendFile('n1')
  queue.resume()
  await queue.idle()
  await queue.edited(file, {base: textSha('heard'), text: 'Mine'})
  const stale = await queue.edited(file, {base: textSha('heard'), text: 'Other'})
  assert.equal(stale.outcome, 'held')
  assert.equal(said(world, file), 'Mine')

  await queue.request(file, {again: true})
  await queue.idle()
  assert.equal((await queue.state(file)).proposal.text, 'heard')
  await queue.accept(file, 'mine')
  assert.equal(speech(world, file).proposal, null)
  assert.equal(said(world, file), 'Mine')

  await queue.request(file, {again: true})
  await queue.idle()
  await queue.accept(file, 'theirs')
  assert.equal(said(world, file), 'heard')
  assert.equal(speech(world, file).proposal, null)
})

test('an engine that is not local is refused without an answered card, and the fake one is never called', async t => {
  const world = await recorded(t),
    queue = queueOf(world),
    far = engine({local: false})
  queue.engines([far])
  const file = await world.sendFile('n1')
  queue.resume()
  await queue.idle()
  assert.equal(speech(world, file).state, 'unsupported')
  assert.deepEqual(await queue.request(file, {language: 'en-US'}), {ok: false, code: 'needs_person'})
  await queue.idle()
  assert.equal(far.calls.length, 0)
})

test('both entries of speechDoors through the door of 5a with a made-up host and engine', async t => {
  const world = await notesWorld(t, {doors: speechDoors})
  await world.addNote('n1')
  const fake = engine()
  const ask = (entry, input, peer = null) =>
    world.door.handle({surface: peer ? 'portal' : 'app', peer, body: {entry, input}}).then(answer => answer.value)
  const file = await world.sendFile('n1')
  transcriptsOf(world.host).engines([fake])
  await transcriptsOf(world.host).idle()
  const state = await ask('notes.speech.state', {file})
  assert.equal(state.state, 'ready')
  assert.equal(state.transcript, 'heard')

  assert.equal((await ask('notes.speech', {file, action: 'request', language: 'de-DE'})).ok, true)
  await transcriptsOf(world.host).idle()
  assert.equal(fake.calls.at(-1).language, 'de-DE')
  assert.equal((await ask('notes.speech', {file, action: 'cancel'})).ok, true)
  await assert.rejects(ask('notes.speech.state', {file: 'nothing'}), {code: 'not_found'})
  // A pairing that is not enrolled reads nothing.
  await assert.rejects(ask('notes.speech.state', {file}, {id: 'pair_1'}), {code: 'not_connected'})
})

test('notes.speech with action edit hands base and text to edited: an edit on the present text stands as the person’s, and one on an older text is held as a proposal', async t => {
  const world = await notesWorld(t, {doors: speechDoors})
  await world.addNote('n1')
  const ask = (entry, input) =>
    world.door.handle({surface: 'app', peer: null, body: {entry, input}}).then(answer => answer.value)
  const file = await world.sendFile('n1')
  transcriptsOf(world.host).engines([engine()])
  await transcriptsOf(world.host).idle()
  const base = textSha('heard')

  const mine = await ask('notes.speech', {file, action: 'edit', base, text: 'Mine'})
  assert.equal(mine.ok, true)
  assert.equal(said(world, file), 'Mine')
  assert.equal(speech(world, file).source, 'person')

  const stale = await ask('notes.speech', {file, action: 'edit', base, text: 'Other'})
  assert.equal(stale.outcome, 'held')
  assert.equal(said(world, file), 'Mine')

  await assert.rejects(ask('notes.speech', {file, action: 'edit', base, text: 7}), {code: 'invalid_input'})
})
