// @ts-check
// A file of a chat in the page. It goes up in pieces, as a file of a note does, and comes back the same way. A sent
// message shows a picture as a picture and every other file as a row with its preview.

// The piece of Contract 4G (hub/workspace-uploads.js chunkSize).
const PIECE = 384 * 1024
const PICTURE = /^image\/(?:png|jpeg|gif|webp)$/

export const fileSize = bytes =>
  bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'

const base64 = bytes => {
  let raw = ''
  for (let at = 0; at < bytes.length; at += 16384) raw += String.fromCharCode(...bytes.subarray(at, at + 16384))
  return btoa(raw)
}
const unbase64 = data => Uint8Array.from(atob(data), letter => letter.charCodeAt(0))
const refused = answer => Object.assign(new Error(answer.code), {code: answer.code})

/**
 * The reference of the file once all of it is with the chat. going says where an upload is, and ends it by throwing.
 * @param {(entry: string, input: any, options?: any) => Promise<any>} call
 * @param {string} chat
 * @param {{id: string, name: string, mime: string, bytes: Uint8Array<ArrayBuffer>}} file
 * @param {(part: number) => void} [going]
 */
export async function uploadFile(call, chat, {id, name, mime, bytes}, going = () => {}) {
  const upload = 'up_' + id
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const raw = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  const pieces = Math.ceil(bytes.length / PIECE)
  const begun = await call('notes.begin', {upload, file: id, chat, name, mime, size: bytes.length, raw, pieces})
  if (begun.ok === false) throw refused(begun)
  for (let index = 0; index < pieces; index++) {
    going(index / pieces)
    if (begun.got?.[index]) continue
    const data = base64(bytes.subarray(index * PIECE, (index + 1) * PIECE))
    const taken = await call('notes.piece', {upload, index, data}, {long: 'file'})
    if (taken.ok === false) throw refused(taken)
  }
  const done = await call('notes.finish', {upload})
  if (done.ok === false) throw refused(done)
  return {v: 1, kind: 'media', workspace: done.workspace, id, universe: null, revision: 1, sub: null, label: name}
}

/** All of a file of a chat, as this device may read it. */
async function bytesOf(call, chat, file) {
  const parts = []
  for (let index = 0, count = 1; index < count; index++) {
    const piece = await call('chats.file', {chat, file, index})
    count = piece.pieces
    parts.push(unbase64(piece.data))
  }
  return parts
}

/**
 * The files of one chat as its messages show them. rows(references) is the list under one message.
 * @param {{document: any, call: (entry: string, input: any, options?: any) => Promise<any>, chat: string,
 *   viewing?: () => Promise<{workPreview: Function}>}} given
 */
export function chatFiles({document, call, chat, viewing = () => import('./work-preview.js')}) {
  /** @type {Promise<Map<string, any>> | null} */
  let listed = null
  const urls = new Set()
  const previews = new Set()
  const held = () =>
    (listed ??= call('chats.attached', {chat}).then(found => new Map(found.items.map(item => [item.id, item]))))
  const element = (tag, part, text) => {
    const made = document.createElement(tag)
    made.dataset.part = part
    if (text != null) made.textContent = text
    return made
  }

  async function read(reference, item) {
    if (reference.kind === 'file') {
      const found = await call('files.read', {chat, file: reference.id})
      return new File([found.data[0].value.text], reference.label, {type: 'text/plain'})
    }
    return new File(await bytesOf(call, chat, reference.id), item.name, {type: item.type})
  }

  function row(reference, item) {
    const made = element('li', 'sent-file')
    const name = item?.name ?? reference.label
    if (item && PICTURE.test(item.type)) {
      const picture = element('img', 'sent-picture')
      picture.alt = name
      made.append(picture)
      read(reference, item).then(
        file => {
          const url = URL.createObjectURL(file)
          urls.add(url)
          picture.src = url
        },
        () => made.replaceChildren(element('span', 'sent-name', name + ' could not be shown'))
      )
      return made
    }
    const open = element('button', 'sent-open')
    open.type = 'button'
    open.append(element('span', 'sent-look', 'Preview'))
    const shown = element('section', 'preview')
    shown.hidden = true
    let preview = /** @type {any} */ (null)
    open.addEventListener('click', async () => {
      try {
        if (preview) return preview.toggle()
        const [{workPreview}, file] = await Promise.all([viewing(), read(reference, item)])
        preview = workPreview({root: shown, opener: open, scope: () => chat})
        previews.add(preview)
        preview.show(file)
      } catch {
        made.append(element('span', 'sent-name', 'This file could not be opened.'))
      }
    })
    made.append(element('span', 'sent-name', item ? `${name} · ${fileSize(item.size)}` : name), open, shown)
    return made
  }

  return {
    rows(references) {
      const list = element('ul', 'sent-files')
      const files = references.filter(one => one.kind === 'file' || one.kind === 'media')
      list.hidden = !files.length
      if (!files.length) return list
      const draw = found => {
        // A picture or a recording of a note that was picked is no file of this chat, and keeps its own place.
        const mine = files.filter(one => one.kind === 'file' || found.has(one.id))
        list.replaceChildren(...mine.map(one => row(one, found.get(one.id))))
        list.hidden = !mine.length
      }
      held().then(
        found => {
          // A file that was sent after the list was read is asked for once more.
          if (files.every(one => one.kind === 'file' || found.has(one.id))) return draw(found)
          listed = null
          return held().then(draw)
        },
        () => (listed = null)
      )
      return list
    },
    dispose() {
      for (const url of urls) URL.revokeObjectURL(url)
      for (const preview of previews) preview.dispose()
    }
  }
}
