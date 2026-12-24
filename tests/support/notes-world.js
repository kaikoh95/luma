// A real host with notes in a temporary folder, for the tests of the files and transcripts of a note.
import {createHash} from 'node:crypto'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {clock as scripted, random} from './clock.js'
import {tempFolder} from './temp.js'

export const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222'

/**
 * @param {import('node:test').TestContext} t
 * @param {{doors?: object, today?: object, classes?: object, dir?: string, at?: number, ports?: (clock: any) => object}} [options] dir and
 *   at open a host again over the folder of an earlier one that was closed, at a later time. ports(clock) gives ports
 *   of the host beside or in place of the three of this world, such as gates.
 */
export async function notesWorld(
  t,
  {doors = {}, today, classes = {notes: 'v1'}, dir = tempFolder(t), at = 1_800_000_000_000, ports = () => ({})} = {}
) {
  const clock = scripted({at})
  const opened = await openEngine({
    dir,
    engine: {
      classes,
      account,
      workspace,
      program: 'test',
      ports: {products: createProducts({kinds: []}), clock, random: random('notes-world'), ...ports(clock)},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors,
      today
    }
  })
  let closed = null
  const close = () => (closed ??= opened.close())
  t.after(close)
  const host = /** @type {any} */ (opened.host)
  let made = 0
  const newId = (prefix = '') => prefix + 'id' + ++made
  const row = (table, id) => host.view.row(table, id)
  const put = (...changes) => host.parts.journal.transact(() => ({changes, value: true}), {lane: 'owner', flush: true})

  async function addNote(id, text = 'A saved note', {draft = false, withheld = false} = {}) {
    const fields = draft ? {text, draft} : {text}
    const answer = await host.workspace.submitLocal({
      account,
      device: 'mac',
      operation: newId('op_'),
      kind: 'note',
      id,
      base: null,
      change: {op: 'create', fields},
      on: null,
      withheld
    })
    if (!answer.ok) throw Error(answer.code)
    return row('notes', id)
  }

  // A file that arrives by the uploads of the host, in one piece. sound true or false makes it a recording.
  async function sendFile(note, {file = newId('file'), bytes = wav(), mime = 'audio/wav', sound = true} = {}) {
    const channel = {device: 'mac', account, workspace, local: true}
    const digest = createHash('sha256').update(bytes).digest('hex')
    const begun = await host.uploads.begin(channel, {
      upload: 'up_' + file,
      file,
      note,
      name: 'take.wav',
      mime,
      size: bytes.length,
      raw: digest,
      pieces: 1,
      sound,
      duration: sound === null ? null : 2
    })
    if (!begun.ok) throw Error(begun.code)
    await host.uploads.piece(channel, {upload: 'up_' + file, index: 0, bytes})
    const done = await host.uploads.finish(channel, {upload: 'up_' + file})
    if (!done.ok) throw Error(done.code)
    return file
  }

  return {
    dir,
    clock,
    host,
    close,
    constellation: opened.constellation,
    door: opened.door,
    today: opened.today,
    newId,
    row,
    put,
    addNote,
    sendFile
  }
}

/** Bytes that begin as a WAV file does. */
export function wav(seed = 'take') {
  const bytes = Buffer.alloc(64)
  bytes.write('RIFF', 0, 'latin1')
  bytes.write('WAVE', 8, 'latin1')
  bytes.write(seed, 44, 'latin1')
  return bytes
}
