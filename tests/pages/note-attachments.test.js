import {beforeEach, test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {noteAttachments} from '../../web/note-attachments.js'
import {fakeDocument, flush} from './dom.js'

const bytes = Buffer.from('synthetic bytes')
const fileRow = (id, more = {}) => ({
  id,
  name: id + '.bin',
  mime: 'application/octet-stream',
  kind: 'file',
  size: bytes.length,
  fingerprint: createHash('sha256').update(bytes).digest('hex'),
  anchor: 0,
  ...more
})
const take = (id, more = {}) =>
  fileRow(id, {name: id + '.webm', mime: 'audio/webm', kind: 'audio', duration: 90, revision: 1, ...more})

beforeEach(() => {
  globalThis.document = fakeDocument()
})

// Attachments in a document, with a host that records what it is asked.
function drawn(files, options = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  const asked = [],
    players = []
  let list = files
  const createPlayer = given => {
    const player = {
      given,
      played: 0,
      seeks: [],
      element: Object.assign(document.createElement('div'), {className: 'luma-player'}),
      play: () => player.played++,
      seek: seconds => player.seeks.push(seconds),
      dispose: () => (player.disposed = true)
    }
    players.push(player)
    return player
  }
  const api = noteAttachments(host, {
    list: () => list,
    request: async data => {
      asked.push(data)
      if (data.action === 'read') return {id: data.fileId, offset: data.offset, bytes: bytes.toString('base64url')}
      if (data.action === 'remove') {
        list = list.filter(file => file.id !== data.fileId)
        return {}
      }
      return {text: 'words of ' + data.fileId}
    },
    limits: {maxFiles: 10, maxFile: 1000, chunkSize: 1000, recordings: true},
    checkpoint: async () => {},
    lock: () => {},
    blocked: () => false,
    ...(options.player ? {...options, player: createPlayer} : options)
  })
  const row = id => host.querySelectorAll('.nf-row').find(one => one.dataset.fileId === id)
  return {
    api,
    host,
    asked,
    players,
    row,
    change: next => {
      list = next
      api.render()
    }
  }
}

const press = (node, name) => node.querySelector('.nf-' + name).click()
// A press on the load control, waited for to its end: the fingerprint is hashed off the loop, so no count of turns covers it.
const load = node => node.querySelector('.nf-load').onclick()
const tap = (node, target = node) => node.dispatch('click', {target})
const selected = node => node.attributes['data-note-selected'] !== undefined

async function open(panel) {
  panel.open = true
  await panel.ontoggle()
}

// The transcript of one recording, as the four entries of the queue answer it.
function speaker(first) {
  const speech = {
    now: {ok: true, state: 'ready', source: 'engine', transcript: 'engine words', sha: 'a', proposal: null, ...first},
    calls: [],
    state: async () => speech.now,
    request: async (id, how) => (speech.calls.push(['request', id, how.again]), {ok: true}),
    cancel: async id => (speech.calls.push(['cancel', id]), {ok: true}),
    accept: async (id, choice) => (speech.calls.push(['accept', id, choice]), {ok: true}),
    edit: async (id, how) => (speech.calls.push(['edit', id, how]), {ok: true})
  }
  return speech
}

test('a recording and a file by pointer, keys and touch events: selected, named, not playing. Copy and Ask AI take exactly it', async () => {
  const picked = [],
    asks = []
  const speech = speaker()
  const view = drawn([take('t1'), fileRow('f1', {name: 'plan.txt', mime: 'text/plain'})], {
    blocks: true,
    workspace: 'w1',
    player: true,
    speech,
    onSelect: id => picked.push(id),
    ask: selection => asks.push(selection)
  })
  const recording = view.row('t1'),
    file = view.row('f1')
  await load(recording)
  assert.equal(recording.attributes['aria-label'], 'Recording t1.webm')
  assert.equal(file.attributes['aria-label'], 'File plan.txt')
  assert.equal(recording.tabIndex, 0)

  recording.dispatch('pointerdown', {target: recording})
  tap(recording)
  assert.deepEqual([selected(recording), selected(file)], [true, false])
  assert.equal(recording.attributes['aria-current'], 'true')
  file.dispatch('keydown', {key: 'Enter', target: file})
  assert.deepEqual([selected(recording), selected(file)], [false, true])
  recording.dispatch('touchstart', {target: recording})
  recording.dispatch('touchend', {target: recording})
  tap(recording)
  assert.equal(selected(recording), true)
  recording.dispatch('keydown', {key: 'Escape', target: recording})
  assert.equal(selected(recording), false)
  recording.dispatch('keydown', {key: ' ', target: recording})
  assert.deepEqual(picked, ['t1', 'f1', 't1', null, 't1'])
  assert.equal(view.players[0].played, 0)

  // A press on a control of the row is not a selection.
  tap(file, file.querySelector('.nf-load'))
  assert.equal(selected(file), false)

  const clipboard = {}
  recording.dispatch('copy', {target: recording, clipboardData: {setData: (type, data) => (clipboard[type] = data)}})
  assert.equal(clipboard['text/plain'], 't1.webm')
  const fragment = JSON.parse(clipboard['web application/x-luma-note'])
  assert.deepEqual(
    fragment.files.map(one => one.id),
    ['t1']
  )
  assert.equal(fragment.workspace, 'w1')

  const {key, read} = view.api.selected()
  assert.equal(key, 't1')
  assert.equal((await read()).text, 'engine words')
  press(recording, 'ask')
  await flush()
  assert.equal(asks.length, 1)
  assert.equal(asks[0].label, 'Recording transcript · t1.webm')
})

test('each transcript state is shown and the recording plays in all of them', async () => {
  const cases = [
    ['queued', 'Waiting to transcribe', 'stop'],
    ['running', 'Transcribing…', 'stop'],
    ['ready', '', 'again'],
    ['none', 'No speech was heard', 'again'],
    ['unsupported', 'Transcription is not available', 'retry'],
    ['failed', 'Transcription failed', 'retry'],
    ['cancelled', 'Transcription cancelled', 'retry']
  ]
  for (const [state, words, action] of cases) {
    globalThis.document = fakeDocument()
    const speech = speaker({state, transcript: state === 'ready' ? 'engine words' : null})
    const view = drawn([take('t1', {speech: state})], {player: true, speech})
    const row = view.row('t1')
    await load(row)
    await open(row.querySelector('.nf-transcript'))
    assert.equal(view.players.length, 1, state)
    assert.equal(row.querySelector('.nf-feedback').textContent, words, state)
    assert.deepEqual(
      ['stop', 'retry', 'again'].filter(name => !row.querySelector('.nf-' + name).hidden),
      [action],
      state
    )
    press(row, action)
    await flush()
    assert.deepEqual(speech.calls[0].slice(0, 2), [action === 'stop' ? 'cancel' : 'request', 't1'], state)
  }
  globalThis.document = fakeDocument()
  const silent = drawn([take('t2', {sound: false, kind: 'video', mime: 'video/webm'})], {speech: speaker()})
  assert.match(silent.row('t2').textContent, /This recording has no sound/)
})

test('an edit, then a new result: the edit stands, and the three choices do what they say', async () => {
  const speech = speaker()
  const view = drawn([take('t1', {speech: 'ready'})], {speech})
  const row = view.row('t1')
  await open(row.querySelector('.nf-transcript'))
  const field = row.querySelector('.nf-speech')
  field.value = 'my words'
  field.oninput()
  assert.equal(view.api.dirty, true)

  speech.now = {...speech.now, transcript: 'other words', sha: 'b'}
  view.change([take('t1', {speech: 'ready', revision: 2})])
  await flush()
  assert.equal(field.value, 'my words')
  press(row, 'save')
  await flush()
  // The edit names the text that it was made on, not the one that came in meanwhile.
  assert.deepEqual(speech.calls.pop(), ['edit', 't1', {base: 'a', text: 'my words'}])

  speech.now = {
    ...speech.now,
    source: 'person',
    transcript: 'my words',
    sha: 'c',
    proposal: {key: 'k', text: 'new words'}
  }
  view.change([take('t1', {speech: 'ready', revision: 3})])
  await flush()
  assert.equal(field.value, 'my words')
  assert.equal(row.querySelector('.nf-proposal').hidden, false)
  const compared = row.querySelector('.nf-compared')
  assert.equal(compared.hidden, true)
  press(row, 'compare')
  assert.equal(compared.hidden, false)
  assert.match(compared.textContent, /my words.*new words/s)
  press(row, 'theirs')
  await flush()
  assert.deepEqual(speech.calls.pop(), ['accept', 't1', 'theirs'])
  press(row, 'mine')
  await flush()
  assert.deepEqual(speech.calls.pop(), ['accept', 't1', 'mine'])
})

test('a time link opens the right recording at its time, also with two in one note', async () => {
  const view = drawn([take('t1'), take('t2')], {player: true})
  const link = (id, ms) => ({kind: 'media', id, sub: 't=' + ms})
  assert.equal(await view.api.open(link('t2', 61500)), true)
  assert.equal(view.players.length, 1)
  assert.equal(view.players[0].given.label, 't2.webm')
  assert.equal(view.players[0].given.duration, 90)
  assert.deepEqual(view.players[0].seeks, [61.5])
  assert.equal(await view.api.open(link('t1', 2000)), true)
  assert.deepEqual(view.players[1].seeks, [2])
  assert.equal(await view.api.open(link('t2', 0)), true)
  assert.deepEqual([view.players.length, view.players[0].seeks], [2, [61.5, 0]])
  assert.deepEqual(
    view.players.map(player => player.played),
    [0, 0]
  )
  assert.equal(await view.api.open(link('gone', 1)), false)
  assert.equal(await view.api.open({kind: 'note', id: 't1', sub: 't=1'}), false)
  view.api.dispose()
  assert.deepEqual(
    view.players.map(player => player.disposed),
    [true, true]
  )
})

test('delete asks once more and takes that recording alone', async () => {
  const view = drawn([take('t1'), take('t2')], {player: true})
  const row = view.row('t1')
  assert.equal(row.querySelector('.nf-remove').textContent, 'Delete recording')
  press(row, 'remove')
  assert.equal(row.querySelector('.nf-confirm').textContent, 'Delete recording?')
  assert.deepEqual(view.asked, [])
  press(row, 'keep')
  press(row, 'remove')
  press(row, 'confirm')
  await flush()
  assert.deepEqual(view.asked, [{action: 'remove', fileId: 't1'}])
  assert.equal(view.row('t1'), undefined)
  assert.notEqual(view.row('t2'), undefined)
})

test('without the options today’s cases stand unchanged', async () => {
  const view = drawn([take('t1')])
  const row = view.row('t1')
  assert.equal(row.tabIndex, undefined)
  assert.deepEqual(row.attributes, {})
  assert.equal(row.querySelector('.nf-remove').textContent, 'Remove')
  assert.equal(row.querySelector('.nf-generate').textContent, 'Transcribe on Mac')
  await load(row)
  assert.equal(row.querySelector('.nf-preview').tag, 'audio')
  assert.equal(view.players.length, 0)
  assert.equal(await view.api.open({kind: 'media', id: 't1', sub: 't=1'}), false)
})

test('a media row whose block its note does not have, with anchor null, is drawn once with the note and plays. A row without the keys speech and block is a plain file', async () => {
  const placed = []
  const view = drawn([take('t1', {anchor: null, block: 'blk_elsewhere'}), fileRow('f1', {anchor: null})], {
    player: true,
    speech: speaker(),
    place: entries => placed.push(entries.map(entry => entry.file.id))
  })
  view.api.render()
  assert.equal(view.host.querySelectorAll('.nf-row').length, 2)
  assert.deepEqual(placed.at(-1), ['t1', 'f1'])
  await load(view.row('t1'))
  assert.equal(view.players.length, 1)
  const plain = view.row('f1')
  assert.equal(plain.querySelector('.nf-transcript'), null)
  assert.equal(plain.querySelector('.nf-load').textContent, 'Load file')
})
