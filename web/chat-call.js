// @ts-check
// Contract 5.14, part 8: the call of one chat, and dictation beside it. A call is on until hangUp. Each utterance
// is one send of the store, or one queue while a turn runs, and the draft of the composer is never read or
// written. Dictation is another session: its words go to insert, and nothing is sent. Neither draws anything.
//
// voice is handed in by the page: voice(handlers) -> the session of web/voice-session.js for this window.
import {speakable} from './chat-results.js'

const ENDED = 'Call ended.'
const NOT_SENT = 'That was not sent. Say it again, or type it.'
const NOT_YET = 'That is not sent yet. It goes when Luma can be reached again.'

// The words of a call are not the draft: the store leaves the draft of the chat and its undo as they are.
const KEEP = {keep: true}

const inFlight = state => state === 'sending' || state === 'running' || state === 'waiting'
const runs = live => inFlight(live.turn.state) || live.turn.paused === true
const nameOf = live => live.turn.key ?? live.turn.id
const spoken = text => ({text, references: [], files: [], machine: null, answer_only: false, local_only: false})

/** @param {any} options */
export function createCall({voice, store, chat}) {
  const listeners = new Set(),
    // The state of each turn as the call last saw it: a turn is read aloud once, when it leaves that state.
    seen = new Map()
  let session = /** @type {any} */ (null),
    off = /** @type {any} */ (null),
    told = /** @type {any} */ (null),
    heard = '',
    sending = 0

  const turns = () => store.chat(chat).turns

  function state() {
    const now = session?.state()
    if (!now?.active)
      return {active: false, phase: null, heard: '', code: told?.code ?? null, message: told?.message ?? '', chat}
    let {phase} = now
    if (phase === 'listening')
      phase = heard ? 'recognised' : sending ? 'sending' : turns().some(runs) ? 'waiting' : 'listening'
    return {
      active: true,
      phase,
      heard,
      code: now.code || told?.code || null,
      message: now.error || told?.message || '',
      chat
    }
  }
  function emit() {
    const now = state()
    for (const listener of listeners) listener(now)
  }

  // What a turn of this chat comes to while the call is on is said once: the answer where it may be read aloud,
  // else the sentence of its state. An answer whose text is still being read waits for it.
  function changed() {
    if (!session?.state().active) return
    let say = ''
    for (const live of turns()) {
      const {turn} = live
      if (live.gap) continue
      const was = seen.get(nameOf(live))
      seen.set(nameOf(live), turn.state)
      if (!inFlight(was) || was === turn.state || !turn.operation) continue
      if (turn.state === 'running' || turn.state === 'sending') continue
      const text = live.final && live.text ? live.text : (turn.answer?.text ?? '')
      say = speakable({...turn, answer: {text}})
    }
    if (say) session.speak(say)
    else emit()
  }

  async function utterance(text) {
    told = null
    sending++
    emit()
    let code = null
    try {
      const draft = spoken(text)
      const sent = await (turns().some(runs) ? store.queue(chat, draft, 'next', KEEP) : store.send(chat, draft, KEEP))
      code = sent?.code ?? null
    } catch (error) {
      code = /** @type {any} */ (error)?.code ?? 'failed'
    }
    sending--
    if (code) {
      told = {code, message: code === 'unreachable' ? NOT_YET : NOT_SENT}
      if (session?.state().active) session.speak(told.message)
    }
    emit()
  }

  function close() {
    const last = session
    session = null
    last?.dispose()
    off?.()
    off = null
    heard = ''
    seen.clear()
  }

  return Object.freeze({
    // On a call that is interrupted it is the button Resume.
    start() {
      if (session?.state().active) {
        session.resume()
        return true
      }
      close()
      told = null
      for (const live of turns()) seen.set(nameOf(live), live.turn.state)
      session = voice({
        live: true,
        onState: emit,
        onTranscript: utterance,
        onDraft: text => {
          heard = text
          emit()
        }
      })
      off = store.on(id => {
        if (id == null || id === chat) changed()
      })
      if (session.start()) return true
      // No call began: this browser has no voice input, or the page is hidden.
      const {code, error} = session.state()
      close()
      told = code ? {code, message: error} : null
      emit()
      return false
    },
    hangUp() {
      if (!session) return
      close()
      told = {code: 'hung_up', message: ENDED}
      emit()
    },
    pause(value = true) {
      session?.pause(value)
    },
    mute(value = true) {
      session?.mute(value)
    },
    state,
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
}

// Dictation: one capture into the composer. The text in the composer is its confirmation, so nothing else shows.
/** @param {any} options */
export function createDictate({voice, insert}) {
  const listeners = new Set()
  let session = /** @type {any} */ (null),
    told = /** @type {any} */ (null),
    heard = ''

  const state = () => ({active: Boolean(session), heard, code: told?.code ?? null, message: told?.message ?? ''})
  function emit() {
    const now = state()
    for (const listener of listeners) listener(now)
  }
  function stop() {
    const last = session
    session = null
    last?.dispose()
    heard = ''
    emit()
  }

  return Object.freeze({
    start() {
      if (session) return true
      told = null
      const made = voice({
        onState: now => {
          if (session !== made) return
          if (now.phase === 'error') told = {code: now.code, message: now.error}
          // The session of today pauses by itself after silence, and ends with a reason: dictation is over then.
          if (now.phase === 'error' || now.phase === 'paused') stop()
          else emit()
        },
        onTranscript: text => {
          insert(text)
          stop()
        },
        onDraft: text => {
          heard = text
          emit()
        }
      })
      session = made
      const on = made.start()
      if (!on && session === made) stop()
      return on
    },
    stop,
    state,
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
}
