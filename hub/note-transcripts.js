// @ts-check
// Contract 5.12, TRANSCRIPT: one queue of jobs of speech over the media rows. The row is the job: finish writes it as
// queued, so that no end of the process loses it, and every step of a job is written back to it by transcribed.
import {sha} from './engine-identity.js'
import {textSha} from './workspace-import.js'
import {canonical} from '../web/workspace-crypto.js'

// The limit of today on one transcript (hub/note-files.js).
export const maxTranscript = 96_000
const languagePattern = /^[a-zA-Z-]{2,35}$/
const heardKinds = ['audio', 'video']

const refused = code => ({ok: false, code})

// One job for one key: the sound, the language and the engine that hears it.
const keyOf = (body, language, engine) =>
  sha(Buffer.from(canonical([body.raw, language, engine.id, engine.version, engine.settings ?? null])))

const joined = segments =>
  segments
    .map(segment => segment.text.trim())
    .filter(Boolean)
    .join('\n')

/**
 * @param {{workspace: any, view: any, uploads: any, engines?: any[] | null, clock?: any}} given
 */
export function createTranscripts({workspace, view, uploads, engines = null}) {
  let list = engines,
    more = false
  /** @type {Promise<void> | null} */
  let working = null
  /** @type {{file: string, controller: AbortController} | null} */
  let current = null

  const found = file => {
    const row = view.row('media', file)
    return row && row.status !== 'deleted' ? row : null
  }
  const local = () => list?.find(engine => engine.local === true && engine.available()) ?? null

  const write = (row, state, x = {}) => {
    const {key = null, engine = null, language = null, segments = []} = row.body.speech ?? {}
    return workspace.transcribed({file: row.id, key, engine, language, state, segments, text: null, ...x})
  }

  // A recording without a local engine waits as unsupported, and is picked up once one is there.
  const due = row => {
    const state = row.body.speech?.state
    return state === 'queued' || state === 'running' || (state === 'unsupported' && !!local())
  }

  async function run(row) {
    const engine = local()
    if (!engine) {
      await write(row, 'unsupported')
      return
    }
    const file = row.id
    const {speech, name, type} = row.body
    const language = speech.language ?? null
    const key = keyOf(row.body, language, engine)
    const before = speech.key === key ? speech.segments : []
    const job = {file, controller: new AbortController()}
    // Before the first wait, so that a cancel finds the job.
    current = job
    try {
      const {signal} = job.controller
      const about = {key, engine: engine.id, language}
      const started = await write(row, 'running', {...about, segments: before})
      // A row that this queue may not write, such as that of another account, is never heard.
      if (!started.ok || signal.aborted) return
      let result = null
      try {
        const pieces = await uploads.pieces(file)
        if (pieces) {
          const asked = {file: {...pieces, name, type}, language, from: before.at(-1)?.to ?? 0, signal}
          result = await engine.run(asked)
        }
      } catch {
        // The recording stays playable, and the job can be asked again.
      }
      if (!signal.aborted) await finish(file, about, before, result)
    } finally {
      current = null
    }
  }

  async function finish(file, about, before, result) {
    const row = found(file)
    const speech = row?.body.speech
    if (!speech || speech.state === 'cancelled') return
    // A person typed while the engine ran: what it brings is a proposal. Any other new key is a newer job.
    const overtaken = speech.key !== about.key
    if (overtaken && speech.source !== 'person') return
    const segments = result ? [...before, ...(result.segments ?? [])] : before
    const text = result ? joined(segments) : ''
    const state = !result || Buffer.byteLength(text) > maxTranscript ? 'failed' : text ? 'ready' : 'none'
    if (state !== 'ready') {
      if (!overtaken) await write(row, state, {...about, segments})
      return
    }
    // The segments are kept before the text, so that a process that ends between the two asks for no sound again.
    if (!overtaken) await write(row, 'running', {...about, segments})
    const written = await write(found(file) ?? row, 'ready', {...about, segments, text})
    if (!written.ok && written.code === 'invalid_input') await write(row, 'failed', {...about, segments})
  }

  async function drain() {
    await null
    while (more) {
      more = false
      // Each row once in a pass: one that cannot be written does not turn the queue for ever.
      const passed = new Set()
      let row
      while ((row = view.rows('media').find(x => x.status !== 'deleted' && !passed.has(x.id) && due(x)))) {
        passed.add(row.id)
        await run(row)
      }
    }
    working = null
  }

  function wake() {
    if (list === null) return
    more = true
    working ??= drain().catch(() => {
      working = null
    })
  }

  uploads.onFinish(wake)

  async function request(file, {language = null, again = false} = {}) {
    const row = found(file)
    if (!row) return refused('not_found')
    if (!heardKinds.includes(row.body.kind)) return refused('invalid_input')
    if (!(language === null || (typeof language === 'string' && languagePattern.test(language))))
      return refused('invalid_input')
    if (row.body.sound === false) return {ok: true, state: 'none'}
    const engine = local()
    if (!engine && list !== null) {
      // Sound leaves this device only after a card that the owner answered, and no such engine is built.
      if (list.some(x => x.local !== true && x.available())) return refused('needs_person')
      const answer = await write(row, 'unsupported')
      return answer.ok ? {ok: true, state: 'unsupported'} : answer
    }
    const speech = row.body.speech
    const key = engine ? keyOf(row.body, language, engine) : null
    const waiting = speech?.state === 'queued' || speech?.state === 'running'
    const same = speech?.key === key || (speech?.key === null && speech.language === language)
    const done = (['ready', 'none'].includes(speech?.state) && speech.key === key) || speech?.proposal?.key === key
    if ((waiting && same) || (key !== null && done && !again)) return {ok: true, state: speech.state}
    const segments = !again && speech?.key === key ? speech.segments : []
    const answer = await workspace.transcribed({
      file,
      key,
      engine: engine?.id ?? null,
      language,
      state: 'queued',
      segments,
      text: null
    })
    if (!answer.ok) return answer
    wake()
    return {ok: true, state: 'queued'}
  }

  async function cancel(file) {
    const row = found(file)
    if (!row) return refused('not_found')
    if (current && current.file === file) current.controller.abort()
    const state = row.body.speech?.state ?? 'none'
    if (state !== 'queued' && state !== 'running') return {ok: true, state}
    const answer = await write(row, 'cancelled')
    return answer.ok ? {ok: true, state: 'cancelled'} : answer
  }

  async function state(file) {
    const row = found(file)
    if (!row) return refused('not_found')
    const {speech, transcript = null} = row.body
    const proposed = speech?.proposal
    return {
      ok: true,
      state: speech?.state ?? 'none',
      source: speech?.source ?? null,
      language: speech?.language ?? null,
      engine: speech?.engine ?? null,
      segments: speech?.segments ?? [],
      transcript,
      sha: transcript === null ? null : textSha(transcript),
      proposal: proposed ? {key: proposed.key, text: view.text(proposed.text)?.text ?? null} : null
    }
  }

  // A change of the words by a person. on is what it was made on: where that no longer stands, it is held.
  const change = (row, text, on) =>
    workspace.submitLocal({
      account: row.account,
      device: 'speech',
      operation: 'speech_edit_' + sha(Buffer.from(canonical([row.id, row.revision, text, on]))),
      kind: 'media',
      id: row.id,
      base: row.revision,
      change: {op: 'edit', fields: {transcript: text}},
      on: {transcript: on}
    })

  // base is the sha of the text that the edit was made on, null where there was none.
  async function edited(file, {base, text}) {
    const row = found(file)
    if (!row) return refused('not_found')
    const standing = row.body.transcript ?? null
    const stands = base === (standing === null ? null : textSha(standing))
    return change(row, text, stands ? standing : null)
  }

  async function accept(file, choice) {
    const row = found(file)
    if (!row) return refused('not_found')
    if (choice !== 'theirs' && choice !== 'mine') return refused('invalid_input')
    const proposed = row.body.speech?.proposal
    if (!proposed) return refused('not_found')
    const standing = row.body.transcript
    const text = choice === 'mine' ? standing : view.text(proposed.text)?.text
    return typeof text === 'string' ? change(row, text, standing) : refused('not_found')
  }

  return Object.freeze({
    request,
    cancel,
    state,
    edited,
    accept,
    resume: wake,
    engines(next) {
      list = next
      wake()
    },
    /** Whether a local engine can hear a recording now. */
    available: () => !!local(),
    /** Resolves once no job is left to do. */
    idle: () => working ?? Promise.resolve()
  })
}

const queues = new WeakMap()
// The one queue of a host. It is the owner's: a row of a member is another account, which transcribed refuses.
export function transcriptsOf(host) {
  let queue = queues.get(host)
  if (!queue) {
    queue = createTranscripts({workspace: host.workspace, view: host.view, uploads: host.uploads})
    queues.set(host, queue)
  }
  return queue
}

// ---------------------------------------------------------------- the two entries of the door (Contract 5.11, 3)
const fail = (code, status) => Object.assign(Error(code), {code, status})
const usualBody = 32_768

// The rule of the door of notes: the owner's own row, in the portal only for an enrolled pairing and never a withheld
// one. A removed device reads and asks nothing.
function fileFor({view, channel, input}) {
  if (channel?.account?.standing !== 'owner') throw fail('not_owner', 403)
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw fail('invalid_input', 400)
  if (Buffer.byteLength(JSON.stringify(input)) > usualBody) throw fail('too_large', 413)
  const portal = channel.via === 'portal'
  if (input.device !== undefined) {
    if (typeof input.device !== 'string') throw fail('invalid_input', 400)
    if (portal ? input.device !== channel.handle : !input.device.startsWith('app-')) throw fail('invalid_input', 400)
  }
  const device = portal ? channel.handle : input.device
  const replica = device === undefined ? null : view.row('replicas', device)
  const ours = row => row?.account === channel.account.id && row.workspace === channel.workspace
  const active = replica?.state === 'active' && ours(replica)
  if (replica?.state === 'removed' || (portal && !active)) throw fail('not_connected', 403)
  const row = typeof input.file === 'string' && input.file ? view.row('media', input.file) : null
  const readable =
    ours(row) && row.status !== 'deleted' && row.author?.kind !== 'member' && !(portal && row.withheld !== false)
  if (!readable) throw fail('not_found', 404)
  return input.file
}

export const speechDoors = Object.freeze({
  'notes.speech.state': Object.freeze({
    read: true,
    long: false,
    through: null,
    lane: () => null,
    run: given => transcriptsOf(given.host).state(fileFor(given))
  }),
  'notes.speech': Object.freeze({
    read: false,
    long: false,
    through: 'notes',
    lane: () => 'notes',
    run: given => {
      const file = fileFor(given)
      const queue = transcriptsOf(given.host)
      const {action, language = null, again = false, choice, base, text} = given.input
      if (action === 'request') return queue.request(file, {language, again: again === true})
      if (action === 'cancel') return queue.cancel(file)
      if (action === 'accept') return queue.accept(file, choice)
      // A person's edit of the page: base is the sha of the text it was made on, null where there was none.
      if (action === 'edit' && (base === null || typeof base === 'string') && typeof text === 'string')
        return queue.edited(file, {base, text})
      throw fail('invalid_input', 400)
    }
  })
})
