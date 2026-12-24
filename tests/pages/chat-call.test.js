// The call of a chat (Contract 5.14, part 8) with the real voice session over a scripted recogniser, a scripted
// voice and the scripted clock. The store is plain data in the forms of the contract. No microphone is opened.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCall, createDictate} from '../../web/chat-call.js'
import {voiceSession} from '../../web/voice-session.js'
import {clock as scripted} from '../support/clock.js'

const CHAT = 'chat_1'

// A window with a recogniser and a voice. broken: the constructor throws. deaf: a recogniser never starts.
function world() {
  const time = scripted({at: 0})
  const env = new EventTarget(),
    document = new EventTarget(),
    inputs = [],
    spoken = [],
    timers = new Map(),
    flags = {broken: false, deaf: false}
  let n = 0
  class Recognizer {
    constructor() {
      if (flags.broken) throw new Error('The speech service is not there.')
      inputs.push(this)
    }
    start() {
      if (!flags.deaf) this.onstart()
    }
    abort() {
      this.stopped = true
    }
  }
  Object.assign(env, {
    document,
    crypto: {randomUUID: () => 'call_' + ++n},
    isSecureContext: true,
    performance: {now: () => time.now()},
    navigator: {language: 'en-US'},
    setTimeout(run, ms) {
      const id = ++n,
        stop = new AbortController()
      timers.set(id, stop)
      time.sleep(ms, stop.signal).then(() => {
        if (stop.signal.aborted) return
        timers.delete(id)
        run()
      })
      return id
    },
    clearTimeout(id) {
      timers.get(id)?.abort()
      timers.delete(id)
    },
    SpeechRecognition: Recognizer,
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text
      }
    },
    speechSynthesis: {speak: part => spoken.push(part), cancel() {}}
  })
  const final = text => ({results: [{0: {transcript: text}, isFinal: true}]})
  return {
    time,
    env,
    inputs,
    spoken,
    flags,
    voice: handlers => voiceSession(handlers, env),
    final,
    say: text => inputs.at(-1).onresult(final(text)),
    quiet: () => inputs.at(-1).onerror({error: 'no-speech'}),
    // The voice has read its sentence to the end, and the microphone is open again.
    async listened() {
      spoken.at(-1).onend()
      await time.advance(300)
    }
  }
}

// STORE of the contract, as far as a call reads it. refuse: the code of the next send.
function fakeStore() {
  const turns = [],
    sends = [],
    queues = [],
    drafts = [],
    listeners = new Set()
  let n = 0,
    kept = null
  const emit = () => {
    for (const listener of listeners) listener(CHAT)
  }
  const self = {
    sends,
    queues,
    drafts,
    refuse: null,
    keep: draft => (kept = draft),
    chat: () => ({head: null, turns: [...turns], before: null, queue: null, link: 'live', sending: [], undo: null}),
    async send(chat, draft, options) {
      sends.push({chat, draft, options})
      const key = 'key_' + ++n
      if (self.refuse) {
        const code = self.refuse
        self.refuse = null
        return {chat, key, code}
      }
      turns.push({
        turn: {
          id: 'turn_' + n,
          key,
          chat,
          operation: 'op_' + n,
          kind: 'turn',
          state: 'running',
          reason: null,
          paused: false,
          machine: null,
          ask: {id: 'ask_' + n, text: draft.text, length: draft.text.length, references: []},
          answer: null,
          results: []
        },
        seq: 0,
        text: '',
        final: false,
        link: 'live',
        code: null,
        gap: false
      })
      emit()
      return {chat, key, code: null}
    },
    async queue(chat, draft, mode, options) {
      queues.push({chat, draft, mode, options})
      return {chat, key: 'key_' + ++n, code: null}
    },
    async draft(chat, value) {
      if (value === undefined) return kept
      drafts.push({chat, value})
      kept = value
      return 'device'
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // The turn that runs ends with this answer.
    answer(text) {
      const at = turns.findLastIndex(live => live.turn.state === 'running')
      const live = turns[at]
      turns[at] = {...live, turn: {...live.turn, state: 'done', answer: {text, length: text.length}}, text, final: true}
      emit()
    }
  }
  return self
}

function calling() {
  const w = world(),
    store = fakeStore()
  const call = createCall({voice: w.voice, store, chat: CHAT, clock: w.time})
  const texts = () => store.sends.map(sent => sent.draft.text)
  // One utterance, the pause behind it, the answer and its reading.
  async function turn(text, answer) {
    w.say(text)
    await w.time.advance(900)
    store.answer(answer)
    assert.equal(w.spoken.at(-1).text, answer)
    await w.listened()
  }
  return {...w, store, call, texts, turn}
}

test('with a scripted recogniser: three turns with silence between, a pause inside a sentence, 10 silent rounds and then speech, a failed send, playback that is heard: each utterance is sent once and the call is on', async () => {
  const {call, store, time, inputs, spoken, say, quiet, final, listened, texts, turn} = calling()
  assert.equal(call.state().active, false)
  assert.equal(call.start(), true)
  assert.deepEqual(call.state(), {active: true, phase: 'listening', heard: '', code: null, message: '', chat: CHAT})

  // Three turns, with silence between them.
  for (const [at, word] of ['one', 'two', 'three'].entries()) {
    say(word)
    await time.advance(899)
    assert.equal(store.sends.length, at)
    assert.deepEqual([call.state().phase, call.state().heard], ['recognised', word])
    await time.advance(1)
    assert.equal(store.sends.length, at + 1)
    assert.deepEqual([call.state().phase, call.state().heard], ['waiting', ''])
    store.answer('Answer ' + word)
    assert.equal(call.state().phase, 'speaking')
    await listened()
    quiet()
    await time.advance(500)
    assert.deepEqual([call.state().active, call.state().phase], [true, 'listening'])
  }
  assert.deepEqual(texts(), ['one', 'two', 'three'])
  assert.deepEqual(store.sends[0].draft, {
    text: 'one',
    references: [],
    files: [],
    machine: null,
    answer_only: false,
    local_only: false
  })

  // A pause inside a sentence: the words that follow within the pause belong to the same utterance.
  say('I would like')
  await time.advance(600)
  say('a coffee')
  await time.advance(899)
  assert.equal(store.sends.length, 3)
  await time.advance(1)
  assert.equal(texts().at(-1), 'I would like a coffee')
  assert.equal(store.sends.length, 4)
  store.answer('Coming up.')
  await listened()

  // Ten silent rounds, as a recogniser tells them or simply ends, and then speech.
  for (let round = 0; round < 10; round++) {
    if (round % 2) inputs.at(-1).onend()
    else quiet()
    await time.advance(500)
    assert.deepEqual([call.state().active, call.state().phase], [true, 'listening'])
  }
  await turn('still there', 'Yes.')
  assert.equal(store.sends.length, 5)

  // A send that fails is told, and the next utterance goes.
  store.refuse = 'denied'
  say('this fails')
  await time.advance(900)
  assert.equal(store.sends.length, 6)
  assert.deepEqual([call.state().active, call.state().code], [true, 'denied'])
  assert.match(call.state().message, /not sent/)
  assert.equal(spoken.at(-1).text, call.state().message)
  await listened()
  await turn('this goes', 'Good.')
  assert.equal(call.state().code, null)

  // What the microphone would hear of Luma's own voice is no turn.
  const sent = store.sends.length
  say('read it to me')
  const open = inputs.at(-1)
  const late = open.onresult
  await time.advance(900)
  store.answer('A long answer.')
  assert.equal(call.state().phase, 'speaking')
  assert.equal(open.stopped, true)
  const made = inputs.length
  late(final('A long answer.'))
  await time.advance(5000)
  assert.equal(inputs.length, made)
  assert.equal(store.sends.length, sent + 1)
  await listened()

  assert.deepEqual(texts(), [
    'one',
    'two',
    'three',
    'I would like a coffee',
    'still there',
    'this fails',
    'this goes',
    'read it to me'
  ])
  assert.equal(store.queues.length, 0)
  assert.deepEqual([call.state().active, call.state().phase], [true, 'listening'])
})

test('an utterance while a turn runs is one queue, and the call listens on', async () => {
  const {call, store, time, say} = calling()
  call.start()
  say('first')
  await time.advance(900)
  say('and one more thing')
  await time.advance(900)
  assert.equal(store.sends.length, 1)
  assert.deepEqual(
    store.queues.map(put => [put.chat, put.draft.text, put.mode, put.options]),
    [[CHAT, 'and one more thing', 'next', {keep: true}]]
  )
  assert.deepEqual([call.state().active, call.state().phase], [true, 'waiting'])
})

test('a draft with text, a file and a reference is the same before and after a call', async () => {
  const {call, store, time, say, texts} = calling()
  const draft = {
    text: 'Half a sentence that I',
    references: [
      {v: 1, kind: 'note', workspace: 'w1', id: 'n1', universe: null, revision: 3, sub: null, label: 'Trip'}
    ],
    files: [{id: 'file_1', name: 'list.txt', mime: 'text/plain', bytes: new Uint8Array([108, 105, 115, 116])}],
    machine: 'm1',
    answer_only: false,
    local_only: true
  }
  store.keep(draft)
  const before = structuredClone(draft)
  call.start()
  say('what is on my list')
  await time.advance(900)
  assert.equal(call.state().active, true)
  call.hangUp()
  assert.deepEqual(texts(), ['what is on my list'])
  assert.deepEqual(store.sends[0].draft.references, [])
  assert.deepEqual(store.sends[0].draft.files, [])
  // The store keeps the draft and its undo where the send says so.
  assert.deepEqual(store.sends[0].options, {keep: true})
  assert.deepEqual(store.drafts, [])
  assert.deepEqual(await store.draft(CHAT), before)
})

test('a time-out, a lost network, a denied microphone, no device and a constructor that does not work: interrupted with its own sentence, tried again by itself where that helps, and never told as a hang-up', async () => {
  const sentences = new Set()
  const interrupted = (call, code) => {
    const now = call.state()
    assert.deepEqual([now.active, now.phase, now.code], [true, 'interrupted', code])
    assert.ok(now.message)
    sentences.add(now.message)
  }

  // A recogniser that never starts: the time-out, then again by itself.
  {
    const {call, time, inputs, flags} = calling()
    flags.deaf = true
    call.start()
    assert.equal(call.state().phase, 'requesting')
    await time.advance(60000)
    interrupted(call, 'timeout')
    flags.deaf = false
    await time.advance(499)
    assert.equal(inputs.length, 1)
    await time.advance(1)
    assert.equal(inputs.length, 2)
    assert.deepEqual(call.state(), {active: true, phase: 'listening', heard: '', code: null, message: '', chat: CHAT})
  }

  // A lost network: after 0.5, 1, 2 and 5 s by itself, then with Resume, which is start.
  {
    const {call, time, inputs, store, say} = calling()
    call.start()
    for (const [round, wait] of [500, 1000, 2000, 5000].entries()) {
      inputs.at(-1).onerror({error: 'network'})
      interrupted(call, 'network')
      await time.advance(wait - 1)
      assert.equal(inputs.length, round + 1)
      await time.advance(1)
      assert.equal(inputs.length, round + 2)
      assert.equal(call.state().phase, 'listening')
    }
    inputs.at(-1).onerror({error: 'network'})
    await time.advance(600000)
    assert.equal(inputs.length, 5)
    interrupted(call, 'network')
    assert.equal(call.start(), true)
    assert.equal(inputs.length, 6)
    assert.deepEqual([call.state().phase, call.state().code], ['listening', null])
    say('back again')
    await time.advance(900)
    assert.equal(store.sends.length, 1)
  }

  // A recogniser that ends before it started.
  {
    const {call, time, inputs, flags} = calling()
    flags.deaf = true
    call.start()
    inputs[0].onend()
    interrupted(call, 'interrupted')
    await time.advance(500)
    assert.equal(inputs.length, 2)
  }

  // Trying again does not help these: the call stays interrupted until the person resumes it.
  for (const [error, code] of [
    ['not-allowed', 'not-allowed'],
    ['audio-capture', 'audio-capture']
  ]) {
    const {call, time, inputs} = calling()
    call.start()
    inputs[0].onerror({error})
    interrupted(call, code)
    await time.advance(600000)
    assert.equal(inputs.length, 1)
    interrupted(call, code)
  }

  // A constructor that is there and does not work is never shown as listening.
  {
    const {call, time, inputs, flags} = calling()
    const phases = []
    call.on(now => phases.push(now.phase))
    flags.broken = true
    assert.equal(call.start(), true)
    interrupted(call, 'unavailable')
    await time.advance(600000)
    assert.equal(inputs.length, 0)
    assert.equal(phases.includes('listening'), false)
    flags.broken = false
    call.start()
    assert.equal(call.state().phase, 'listening')
  }

  assert.equal(sentences.size, 6)
})

test('only hangUp ends it. Words such as hang up in an utterance are sent as text', async () => {
  const {call, store, time, inputs, say, quiet, texts, turn} = calling()
  call.start()
  await turn('please hang up now', 'I cannot end a call. Use the button.')
  assert.equal(call.state().active, true)
  say('she said end the call and goodbye')
  await time.advance(900)
  quiet()
  await time.advance(600000)
  assert.deepEqual(texts(), ['please hang up now', 'she said end the call and goodbye'])
  assert.deepEqual([call.state().active, call.state().phase], [true, 'waiting'])

  // Paused by the person it hears nothing and is still a call.
  call.pause()
  assert.deepEqual([call.state().active, call.state().phase], [true, 'paused'])
  call.pause(false)

  const made = inputs.length
  call.hangUp()
  assert.deepEqual(call.state(), {
    active: false,
    phase: null,
    heard: '',
    code: 'hung_up',
    message: 'Call ended.',
    chat: CHAT
  })
  assert.equal(inputs.at(-1).stopped, true)
  await time.advance(600000)
  assert.equal(inputs.length, made)
  assert.equal(store.sends.length, 2)
})

test('words heard just before the hang-up are sent once', async () => {
  const {call, time, say, texts} = calling()
  call.start()
  say('one last thing')
  call.hangUp()
  await time.advance(5000)
  assert.deepEqual(texts(), ['one last thing'])
  assert.equal(call.state().code, 'hung_up')
})

test('dictation puts text into the draft, sends nothing and gives no banner', async () => {
  const {voice, time, inputs, say} = world()
  const store = fakeStore(),
    inserted = []
  const dictate = createDictate({voice, insert: text => inserted.push(text)})
  assert.equal(dictate.start(), true)
  assert.equal(dictate.state().active, true)
  say('buy milk')
  assert.deepEqual(inserted, ['buy milk'])
  assert.deepEqual(dictate.state(), {active: false, heard: '', code: null, message: ''})
  assert.equal(inputs[0].stopped, true)
  await time.advance(600000)
  assert.equal(inputs.length, 1)
  assert.deepEqual([store.sends, store.queues, store.drafts], [[], [], []])
})

test('dictation that fails says why and puts nothing into the draft', () => {
  const {voice, inputs} = world()
  const inserted = []
  const dictate = createDictate({voice, insert: text => inserted.push(text)})
  dictate.start()
  inputs[0].onerror({error: 'not-allowed'})
  const now = dictate.state()
  assert.deepEqual([now.active, now.code, inserted.length], [false, 'not-allowed', 0])
  assert.ok(now.message)
})

test('without the option every case of tests/voice-session.test.js is as before', async () => {
  const {env, time, inputs, flags, final} = world()
  const sent = []
  const session = voiceSession({onTranscript: text => sent.push(text)}, env)
  assert.equal(session.start(), true)

  // Three silent rounds pause the microphone.
  for (let round = 0; round < 2; round++) {
    inputs.at(-1).onerror({error: 'no-speech'})
    assert.equal(session.state().phase, 'requesting')
    await time.advance(500)
    assert.equal(session.state().phase, 'listening')
  }
  inputs.at(-1).onerror({error: 'no-speech'})
  assert.deepEqual([session.state().phase, session.state().paused], ['paused', true])
  session.pause(false)

  // The last words are an utterance at once, and the microphone waits for the answer.
  inputs.at(-1).onresult(final(' hello '))
  assert.deepEqual(sent, ['hello'])
  assert.deepEqual([session.state().active, session.state().phase], [true, 'waiting'])
  const made = inputs.length
  await time.advance(5000)
  assert.equal(inputs.length, made)

  // A lost network and a time-out end the call.
  session.listen()
  inputs.at(-1).onerror({error: 'network'})
  assert.deepEqual([session.state().active, session.state().phase], [false, 'error'])
  assert.ok(session.state().error)
  flags.deaf = true
  session.start()
  await time.advance(60000)
  assert.deepEqual([session.state().active, session.state().phase], [false, 'error'])
  session.dispose()
})
