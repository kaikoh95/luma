import {afterEach, beforeEach, test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {dropTakeNote, noteRecorder} from '../../web/note-recorder.js'
import {createTakeFlow, createTakeJournal} from '../../web/take-journal.js'
import {clock} from '../support/clock.js'
import {fakeIndexedDB} from '../support/indexed-db.js'
import {fakeDocument} from './dom.js'

const set = (name, value) => Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

let time, devices, mounted, databases
databases = 0

const track = kind => ({
  kind,
  readyState: 'live',
  enabled: true,
  onended: null,
  stop() {
    this.readyState = 'ended'
  },
  lose() {
    this.readyState = 'ended'
    this.onended?.()
  }
})
class Stream {
  constructor(tracks = []) {
    this.tracks = tracks
  }
  getTracks() {
    return this.tracks
  }
  getAudioTracks() {
    return this.tracks.filter(one => one.kind === 'audio')
  }
  getVideoTracks() {
    return this.tracks.filter(one => one.kind === 'video')
  }
}

// A recorder that delivers what a test puts into it.
class Recorder {
  static isTypeSupported = type => type.endsWith('/webm')
  constructor(stream) {
    this.stream = stream
    this.state = 'inactive'
    devices.recorders.push(this)
  }
  start() {
    this.state = 'recording'
  }
  pause() {
    this.state = 'paused'
  }
  resume() {
    this.state = 'recording'
  }
  emit(text) {
    this.ondataavailable({data: new Blob([text])})
  }
  stop() {
    this.state = 'inactive'
    this.emit('end')
    this.onstop?.()
  }
}

beforeEach(() => {
  globalThis.indexedDB = fakeIndexedDB()
  time = clock({at: 1_000_000})
  mounted = []
  devices = {
    asked: [],
    tracks: [],
    recorders: [],
    // What the next picker answers.
    picked: ['video', 'audio']
  }
  const give = kinds => {
    const made = kinds.map(track)
    devices.tracks.push(...made)
    return new Stream(made)
  }
  set('document', fakeDocument())
  set('navigator', {
    language: 'en-US',
    mediaDevices: {
      getUserMedia: async () => {
        devices.asked.push('microphone')
        return give(['audio'])
      },
      getDisplayMedia: async () => {
        devices.asked.push('picker')
        return give(devices.picked)
      }
    }
  })
  set('window', {
    isSecureContext: true,
    MediaRecorder: Recorder,
    MediaStream: Stream,
    addEventListener() {},
    removeEventListener() {}
  })
  set('MediaRecorder', Recorder)
  set('MediaStream', Stream)
})
afterEach(() => {
  for (const recorder of mounted) recorder.dispose()
})

// The door, as far as a take that goes through asks it.
function door() {
  const uploads = new Map(),
    files = new Map(),
    state = {offline: false, notes: 0, dropped: []}
  const entry = work => async request => {
    if (state.offline) throw new TypeError('lost')
    return work(request)
  }
  const link = {
    note: entry(() => 'note_' + ++state.notes),
    drop: async ({note}) => void state.dropped.push(note),
    begin: entry(request => {
      const row = uploads.get(request.upload) ?? {data: []}
      uploads.set(
        request.upload,
        Object.assign(row, request, {state: request.size === null ? 'reserved' : 'open', got: []})
      )
      return {ok: true, state: row.state, got: []}
    }),
    status: entry(({upload}) => {
      const row = uploads.get(upload)
      return row ? {ok: true, state: row.state, reason: null, got: row.got} : {ok: false, code: 'not_found'}
    }),
    piece: entry(({upload, index, data}) => {
      const row = uploads.get(upload)
      row.data[index] = Buffer.from(data, 'base64')
      row.got[index] = sha(row.data[index])
      return {ok: true, got: row.got}
    }),
    finish: entry(({upload}) => {
      const row = uploads.get(upload)
      row.state = 'done'
      files.set(row.file, {raw: row.raw, pieces: row.pieces, whole: Buffer.concat(row.data)})
      return {ok: true}
    }),
    choose: entry(({upload, choice}) => {
      if (choice === 'discard' && uploads.has(upload)) uploads.get(upload).state = 'discarded'
      return {ok: true}
    }),
    file: entry(({file}) => ({pieces: files.get(file).pieces, raw: files.get(file).raw}))
  }
  return {link, files, uploads, state}
}

// A player with the element that the recorder reads a length from. It plays nothing.
function players() {
  const all = []
  const create = given => {
    const element = document.createElement('div'),
      media = document.createElement(given.kind)
    element.append(media)
    const player = {
      given,
      element,
      media,
      sources: [],
      set: ({source}) => player.sources.push(source),
      // The element learns how long what it plays is.
      length(seconds) {
        media.duration = seconds
        media.dispatch('durationchange')
      },
      dispose: () => (player.disposed = true)
    }
    all.push(player)
    return player
  }
  return {all, create}
}

// A page over the database. A second one of the same name is the page after a reload.
function page({name = 'takes' + ++databases, server = door(), scope = 'me/space', flow, ...options} = {}) {
  let made = 0
  const journal = createTakeJournal({database: name, clock: time, newId: () => name + '_' + time.now() + '_' + ++made})
  const real = createTakeFlow({journal, link: server.link, clock: time})
  const made_ = players()
  const host = document.createElement('div')
  document.body.append(host)
  const said = [],
    source = {value: 'https://note.invalid/file'}
  const recorder = noteRecorder(host, {
    announce: text => said.push(text),
    take: {
      journal,
      flow: flow ?? real,
      scope,
      note: () => null,
      anchor: () => 0,
      source: async () => source.value,
      player: made_.create
    },
    ...options
  })
  mounted.push(recorder)
  const root = host.childNodes[0]
  const nodes = () => root.all()
  const button = name => nodes().find(node => node.dataset.nr === name)
  return {
    name,
    server,
    journal,
    recorder,
    host,
    root,
    said,
    source,
    players: made_.all,
    button,
    nodes,
    cards: () => nodes().filter(node => node.className.split(' ').includes('nr-take')),
    text: () => shown(root),
    press(one) {
      const node = button(one)
      assert.ok(node && visible(node), 'no button ' + one)
      node.click()
    },
    check(one, value = true) {
      const node = button(one)
      node.checked = value
      node.onchange?.()
    }
  }
}
const visible = node => !node.hidden && (!node.parentNode || visible(node.parentNode))
const shown = node => (node.hidden ? '' : [node.own, ...node.childNodes.map(shown)].filter(Boolean).join(' '))

const until = async is => {
  while (!is()) await time.advance(500)
}
// Records by the mode named, up to the first piece.
async function record(at, mode = 'microphone') {
  at.press(mode)
  at.check('consent')
  at.press('start')
  await until(() => devices.recorders.at(-1)?.state === 'recording')
  devices.recorders.at(-1).emit('sound')
}
const live = () => devices.tracks.filter(one => one.readyState === 'live')

test('Microphone, then Screen, Window or Tab: the mode is named before anything starts, and only the second opens the picker', async () => {
  const at = page()
  assert.equal(at.button('microphone').textContent, 'Microphone')
  assert.equal(at.button('screen').textContent, 'Screen, Window or Tab')
  at.press('microphone')
  assert.deepEqual(devices.asked, [])
  at.check('consent')
  at.press('start')
  await until(() => devices.recorders.length === 1)
  assert.deepEqual(devices.asked, ['microphone'])
  at.press('stop')
  await until(() => at.cards()[0]?.dataset.state === 'saved')
  at.press('screen')
  assert.deepEqual(devices.asked, ['microphone'])
  at.check('consent')
  at.press('start')
  await until(() => devices.recorders.length === 2)
  assert.deepEqual(devices.asked, ['microphone', 'picker'])
})

test('a picker that gives a picture only: the take says that it has no sound, and no microphone is added', async () => {
  devices.picked = ['video']
  const at = page()
  await record(at, 'screen')
  assert.match(at.text(), /Screen · No sound/)
  assert.deepEqual(devices.asked, ['picker'])
  assert.deepEqual(devices.recorders[0].stream.getAudioTracks(), [])
  const [take] = await at.journal.list('me/space')
  assert.deepEqual(take.sound, {microphone: false, shared: false})
  assert.equal(take.mode, 'screen')
  at.press('stop')
  await until(() => at.cards()[0]?.dataset.state === 'saved')
  assert.match(at.text(), /Saved to note · No sound/)
})

test('Stop, reload, open: saved without another press', async () => {
  const server = door()
  const first = page({server})
  server.state.offline = true
  await record(first)
  first.press('stop')
  await until(() => first.cards()[0]?.dataset.state === 'here')
  assert.match(first.text(), /Saved here/)
  first.recorder.dispose()

  server.state.offline = false
  const second = page({name: first.name, server})
  await until(() => second.cards()[0]?.dataset.state === 'saved')
  assert.match(second.text(), /Saved to note/)
  assert.equal(server.files.size, 1)
  assert.equal(String([...server.files.values()][0].whole), 'soundend')
})

test('minimise, another note and back: the take goes on. A lost permission, sign-out and a change of account stop every track and keep what is there', async () => {
  const at = page()
  await record(at)
  at.press('minimise')
  assert.equal(at.button('minimise').textContent, 'Expand')
  assert.equal(visible(at.button('stop')), true)
  at.host.remove()
  devices.recorders[0].emit(' more')
  document.body.append(at.host)
  at.press('minimise')
  assert.equal(at.recorder.state, 'recording')
  assert.equal(live().length, 1)

  devices.tracks[0].lose()
  await until(() => at.cards()[0]?.dataset.state === 'saved')
  assert.equal(live().length, 0)
  assert.equal(String([...at.server.files.values()][0].whole), 'sound moreend')

  // Sign-out and a change of account: the host disposes, and nothing is sent from here.
  const server = door()
  const other = page({server})
  server.state.offline = true
  await record(other, 'screen')
  assert.equal(live().length, 2)
  other.recorder.dispose()
  assert.equal(live().length, 0)
  let kept
  do {
    await time.advance(500)
    ;[kept] = await other.journal.list('me/space')
  } while (kept?.state !== 'here')
  assert.equal(String(Buffer.from(await other.journal.read(kept, 0, kept.bytes))), 'soundend')
  assert.equal(server.files.size, 0)
})

test('no Insert transcript and no Insert timestamp with take given. Export and Delete are there. The live text stays an optional draft', async () => {
  class Speech {
    static available = async () => 'available'
    start() {
      devices.speech = this
    }
    abort() {}
  }
  Speech.prototype.processLocally = false
  window.SpeechRecognition = Speech
  const at = page()
  at.press('microphone')
  assert.equal(at.button('live').checked, false)
  at.check('live')
  await until(() => at.button('live').checked && /on this device/.test(at.text()))
  at.check('consent')
  at.press('start')
  await until(() => devices.speech)
  devices.speech.onresult({results: [[{transcript: 'hello there'}]]})
  devices.recorders[0].emit('sound')
  assert.match(at.text(), /Draft from your microphone/)
  at.press('stop')
  await until(() => at.cards()[0]?.dataset.state === 'saved')
  const labels = at
    .nodes()
    .filter(node => node.tag === 'button')
    .map(node => node.textContent)
  assert.equal(
    labels.some(label => /insert|timestamp|^save|^add to/i.test(label)),
    false
  )
  assert.equal(at.button('draft').value, 'hello there')
  assert.equal(visible(at.button('export')), true)
  assert.equal(visible(at.button('delete')), true)
  assert.equal([...at.server.uploads.values()][0].transcript, undefined)

  at.press('delete')
  assert.equal(at.cards().length, 1)
  at.press('delete')
  await until(() => at.cards().length === 0)
  assert.equal((await at.journal.list('me/space')).length, 0)
  assert.equal(at.server.files.size, 1)
})

// A flow that tells what a test gives it.
function scripted() {
  let listener
  const chosen = []
  return {
    chosen,
    tell: take => listener(take),
    flow: {
      on: given => ((listener = given), () => {}),
      resume: async () => {},
      choose: async (take, choice) => {
        chosen.push(choice)
        return take
      }
    }
  }
}
const made = more => ({id: 't1', scope: 'me/space', name: 'Luma-audio.webm', mime: 'audio/webm', bytes: 0, ...more})

test('a take at open with reason unreadable_media shows Saving to note and no failure', () => {
  const script = scripted()
  const at = page({flow: script.flow})
  script.tell(made({state: 'sending', reason: 'unreadable_media'}))
  assert.match(at.text(), /Saving to note/)
  assert.doesNotMatch(at.text(), /Failed|cannot read/)
  assert.equal(at.button('file'), undefined)
})

test('a failed take shows its reason and the actions of that reason', async () => {
  const script = scripted()
  const at = page({flow: script.flow})
  script.tell(made({state: 'failed', reason: 'unreadable_media'}))
  assert.match(at.text(), /Failed.*cannot read/)
  assert.equal(at.button('restore'), undefined)
  at.press('file')
  assert.deepEqual(script.chosen, ['file'])
})

test('link.drop removes a note without title, text and file at the version it read, and leaves one with any of them, or with another take of this device', async () => {
  const journal = createTakeJournal({database: 'drop', clock: time, newId: () => 'id' + ++databases})
  const notes = {
    empty: {title: '', text: ' \n ', version: 'r:1:0'},
    titled: {title: 'Plan', text: '', version: 'r:1:0'},
    written: {title: '', text: 'words', version: 'r:1:0'},
    filed: {title: '', text: '', attachments: [{id: 'f'}], version: 'r:1:0'},
    shared: {title: '', text: '', version: 'r:1:0'}
  }
  const asked = []
  const store = {open: async id => notes[id], request: async data => void asked.push(data)}
  const drop = dropTakeNote({store, journal, scope: 'me/space'})
  for (const note of ['empty', 'shared', 'shared']) await journal.start({note, scope: 'me/space', mode: 'microphone'})
  for (const note of Object.keys(notes)) await drop({note})
  assert.deepEqual(asked, [{op: 'remove', kind: 'notes', id: 'empty', version: 'r:1:0'}])
})

test('the copy of a saved take goes once the player has the length of the file in the note, also after a reload, and stays where the player has none', async () => {
  const at = page()
  await record(at)
  at.press('stop')
  await until(() => at.players[0]?.sources.includes(at.source.value))
  // The length of the take alone is not the length of the file.
  assert.equal((await at.journal.list('me/space')).length, 1)
  at.players[0].length(Infinity)
  assert.equal((await at.journal.list('me/space')).length, 1)
  at.recorder.dispose()

  const again = page({name: at.name, server: at.server})
  await until(() => again.players[0]?.sources.includes(again.source.value))
  again.players[0].length(3)
  let left
  do {
    await time.advance(500)
    left = await again.journal.list('me/space')
  } while (left.length)
  await until(() => !visible(again.button('delete')))
  assert.equal(visible(again.button('export')), true)
})

test('a browser without getDisplayMedia hides the screen mode with a short reason, and the recorder names the device that records', () => {
  delete navigator.mediaDevices.getDisplayMedia
  const at = page()
  assert.equal(visible(at.button('screen')), false)
  assert.equal(visible(at.button('microphone')), true)
  assert.match(at.text(), /can’t record a screen/)
  assert.match(at.text(), /this device/)
})

test('recordings from before that cannot be opened are named as locked', async () => {
  await new Promise(done => {
    const request = indexedDB.open('luma.recordings.v1', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('takes')
      request.result.createObjectStore('chunks')
    }
    request.onsuccess = () => {
      const tx = request.result.transaction(['takes'], 'readwrite')
      tx.objectStore('takes').put({}, ['owner', 'one'])
      tx.oncomplete = done
    }
  })
  const at = page()
  await until(() => /locked/.test(at.text()))
  assert.equal(at.cards().length, 0)
})

test('with the picture off a shared tab is recorded as sound alone, and without any sound nothing starts', async () => {
  devices.picked = ['video']
  const at = page()
  at.press('screen')
  assert.match(at.text(), /about 5 minutes with the picture, about 2 hours with sound alone/)
  at.check('consent')
  at.check('picture', false)
  at.press('start')
  await until(() => at.recorder.state === 'idle')
  assert.equal(devices.recorders.length, 0)
  assert.deepEqual(live(), [])
  assert.match(at.said.at(-1), /Nothing would be recorded/)
  devices.picked = ['video', 'audio']
  at.press('screen')
  at.check('consent')
  at.check('picture', false)
  at.press('start')
  await until(() => devices.recorders.length === 1)
  assert.deepEqual(
    devices.recorders[0].stream.getTracks().map(one => one.kind),
    ['audio']
  )
  assert.match(at.text(), /Sound only, no picture/)
  const [take] = await at.journal.list('me/space')
  assert.equal(take.mode, 'microphone')
  assert.match(take.mime, /^audio\//)
})
