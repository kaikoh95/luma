// @ts-check
// Contracts 5.4 and 5.22, IMPORT of the clipboard: each clip of today becomes a CLIP row with its file, and the choice
// of days of an account a POLICY row. Clips come in and never go out, so there is no way back.
import {join} from 'node:path'
import {addRow, bundleFile, isId, isObject, unread} from './workspace-import.js'

export const name = 'clips'
export const keys = ['clips', 'clipRetention', 'clipRevisions']
// The files that lie directly in it. attachments/notes is the notes'.
export const folders = ['attachments']
export const write = null
export const change = null

const retention = [7, 30, 90, 0]
const kinds = ['text', 'image', 'video', 'audio', 'file']
const day = 86_400_000
const word = value => typeof value === 'string' && value !== ''

/**
 * @param {{dir: string, data: any, take: (path: string) => Promise<Buffer | null>, account: string, workspace: string}} options
 */
export async function read({dir, data, take, account, workspace}) {
  const rows = [],
    files = [],
    left = unread()
  // A key that has not the form that today gives it is named whole, and reads as if it were not there.
  const formed = (key, fits, empty) => {
    if (data[key] === undefined) return empty
    if (fits(data[key])) return data[key]
    left.nameRow('clips', null, 'luma.json/' + key, 'invalid_input', data[key])
    return empty
  }
  const clips = formed('clips', Array.isArray, []),
    chosen = formed('clipRetention', isObject, {}),
    revisions = formed('clipRevisions', isObject, {})
  // Today's owner is called owner. A clip without an account is the owner's, as today reads it.
  const of = id => (id === 'owner' ? account : id)
  const daysOf = id => (retention.includes(chosen[id]) ? chosen[id] : 90)
  const now = Date.now()
  const taken = new Set()

  for (const [i, clip] of clips.entries()) {
    const place = 'luma.json/clips/' + i
    const refuse = code => left.nameRow('clips', clip?.id, place, code, clip)
    if (!isObject(clip)) {
      refuse('invalid_input')
      continue
    }
    const {id, from, kind, createdAt, accountId = 'owner'} = clip
    const at = Date.parse(createdAt),
      text = kind === 'text'
    const whole = text
      ? word(clip.text)
      : word(clip.name) && word(clip.mime) && word(clip.fingerprint) && Number.isSafeInteger(clip.size) && clip.size > 0
    if (!isId(id) || !word(from) || !word(accountId) || !kinds.includes(kind) || Number.isNaN(at) || !whole) {
      refuse('invalid_input')
      continue
    }
    if (taken.has(id)) {
      refuse('key_reused')
      continue
    }
    taken.add(id)
    // A clip that ended does not come back. It is named, so that it is not lost, and nothing of it is carried.
    const days = daysOf(accountId)
    if (days && at + days * day <= now) {
      left.name('clips', id, place, 'deleted')
      continue
    }
    /** @type {{id: string, name: string, size: number, raw: string, pieces: number} | null} */
    let file = null
    if (!text) {
      const bytes = await take(join('attachments', id))
      if (!bytes || bytes.length !== clip.size) {
        refuse(bytes ? 'invalid_input' : 'not_found')
        continue
      }
      const entry = bundleFile(id, bytes, join(dir, 'attachments', id))
      files.push(entry)
      file = {id, name: clip.name, size: entry.size, raw: entry.raw, pieces: entry.pieces}
    }
    addRow(rows, 'clips', {
      form: 'clip',
      id,
      revision: 1,
      account: of(accountId),
      workspace,
      device: from,
      kind,
      text: text ? clip.text : null,
      name: text ? null : clip.name,
      mime: text ? null : clip.mime,
      size: text ? null : clip.size,
      fingerprint: text ? null : clip.fingerprint,
      file,
      createdAt
    })
  }

  // The choice of days of an account, with the revision that today counts for its clips.
  for (const id of new Set([...Object.keys(chosen), ...Object.keys(revisions)])) {
    const revision = Number.isSafeInteger(revisions[id]) && revisions[id] > 0 ? revisions[id] : 1
    addRow(rows, 'clips', {
      form: 'policy',
      id: 'policy_' + of(id),
      revision,
      account: of(id),
      workspace,
      days: daysOf(id)
    })
  }
  return {rows, files: [...files, ...left.files], unresolved: left.unresolved}
}
