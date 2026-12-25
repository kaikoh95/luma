// @ts-check
// The clipboard history of v1, one page for the app and the portal (Contract 5.22; Contract 5.2). One bounded list
// over clipboard.page, whose search asks the door over every clip. What changes a clip goes through SHELL.today
// with today's operations, each only on the surface that has it today: the portal reads clips and deletes none.
import {pageClock} from './engine-client.js'
import {createList, styles as listStyles} from './list-window.js'
import {sheets} from './loading-shell.js'
import {searchField} from './search-field.js'

const PAGE = 50,
  ROW_PX = 64,
  MiB = 1024 * 1024,
  PIECE = 384 * 1024
const DAYS = new Map([
  [7, '1 week'],
  [30, '1 month'],
  [90, '3 months'],
  [0, 'No time limit']
])
// The filter by kind of today's panel. The door is asked: a list never filters its loaded rows.
const FILTERS = [
  [null, 'All'],
  ['text', 'Text'],
  ['image', 'Images'],
  ['audio', 'Audio'],
  ['video', 'Video'],
  ['file', 'Files']
]
const KINDS = {text: 'Text', image: 'Image', audio: 'Audio', video: 'Video', file: 'File'}
// What a browser shows by itself, as today's panel has it.
const PLAYS = {
  image: /^image\/(png|jpeg|gif|webp)$/,
  audio: /^audio\/(mpeg|mp4|x-m4a|ogg|wav|x-wav|flac|webm)$/,
  video: /^video\/(mp4|quicktime|webm|ogg)$/
}
const plays = clip => Object.hasOwn(PLAYS, clip.kind) && PLAYS[clip.kind].test(clip.mime ?? '')
const whole = clip => Number.isSafeInteger(clip.size) && clip.size > 0
const size = n => (n < 1024 ? n + ' B' : n < MiB ? Math.ceil(n / 1024) + ' KiB' : (n / MiB).toFixed(1) + ' MiB')
const nothing = () => {}

export const styles = ['/clip-page.css', ...listStyles]

async function asPNG(blob) {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    return await new Promise((resolve, reject) =>
      canvas.toBlob(made => (made ? resolve(made) : reject(Error('no_image'))), 'image/png')
    )
  } finally {
    bitmap.close()
  }
}

/**
 * MOUNT of Contract 5.2. The app's shell may hand in seed.files = {download(clip), copyImage(clip),
 * preview(clip, signal) -> Promise<Blob>}, today's own ways to the bytes of a file there. parts is for a test.
 * @param {HTMLElement} host
 * @param {any} shell
 * @param {any} [seed]
 * @param {any} [parts]
 */
export function mount(host, shell, seed, parts = {}) {
  const clock = parts.clock ?? pageClock,
    document = parts.document ?? globalThis.document,
    clipboard = parts.clipboard ?? globalThis.navigator?.clipboard,
    app = shell.surface === 'app'
  void sheets(document, styles)

  /** @returns {HTMLElement} */
  const make = (tag, name = '', text = '') => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  const button = (name, text, run) => {
    const node = /** @type {HTMLButtonElement} */ (make('button', name, text))
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }

  // The list fills what the page leaves it: set here, so that it holds before the style has loaded.
  const root = make('div', 'clip-page')
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  const head = make('div', 'library-head clip-head')
  const summary = make('span', 'clip-summary')
  head.append(make('h1', '', 'Clipboard'), summary)
  const tools = make('div', 'clip-tools')
  const status = make('p', 'clip-status')
  status.setAttribute('role', 'status')
  const stop = button('clip-stop', 'Cancel', () => {
    busy?.abort()
    say('Transfer cancelled.')
  })
  stop.hidden = true
  const box = make('div', 'clip-rows')
  // The list draws the rows that fit the height of this box, so the height is a set one: a share of a flex column
  // is none where the host has no height of its own, as in the app. It grows where the host has more.
  Object.assign(box.style, {flex: '1 0 auto', height: '60vh'})

  let files = seed?.files ?? null,
    names = new Map(),
    disposed = false,
    /** @type {any} the question before a change */
    question = null,
    restarted = false,
    problem = false,
    again = false,
    peeking = false,
    total = 0,
    days = 90
  /** @type {number|null} */
  let known = null
  /** @type {unknown} */
  let told
  /** @type {AbortController|null} */
  let busy = null
  /** @type {Promise<void>|null} */
  let running = null
  let retrying = false
  /** @type {any} */
  let place = null
  /** @type {string|null} */
  let shown = null
  /** @type {string|null} */
  let kind = null

  function say(text, more) {
    status.replaceChildren(text, ...(more ? [' ', more] : []))
  }
  function summarize() {
    const kept = DAYS.has(days) && !app ? ' · ' + (days ? 'Kept for ' + DAYS.get(days) : 'No time limit') : ''
    summary.textContent = total + (total === 1 ? ' clip' : ' clips') + kept
    if (select) select.value = String(days)
  }
  function named(state) {
    names = new Map((state?.devices ?? []).map(device => [device.id, device.name]))
  }

  async function page({cursor, query, signal}) {
    let got
    try {
      if (!shell.online()) throw Object.assign(Error('offline'), {code: 'offline'})
      const input = {query: query || null, ...(kind && {kind}), before: cursor ?? null, limit: PAGE}
      got = await shell.engine.call('clipboard.page', input, {signal})
      if (got?.ok === false) throw Object.assign(Error(got.code), {code: got.code})
    } catch (error) {
      if (signal.aborted || disposed) throw error
      const {code, status: answered} = /** @type {any} */ (error)
      if (code === 'cursor_gone' && cursor != null) {
        // The clip that the next page hangs on is gone: the history begins again at the top.
        restarted = true
        queueMicrotask(() => {
          if (!disposed) list.search(field.value()).catch(nothing)
        })
      } else if (cursor != null)
        say(
          'Older clips did not load.',
          button('', 'Try again', () => list.append().catch(nothing))
        )
      else {
        problem = true
        if (answered === 403) say('Shared clipboard is off on this device.')
        else if (['offline', 'unreachable', 'coordinator_offline'].includes(code) || answered === 503)
          say('Luma is offline. The history shows when it is back.')
        else
          say(
            'Clips did not load.',
            button('', 'Try again', () => list.search(field.value()).catch(nothing))
          )
      }
      throw error
    }
    if (cursor == null && !signal.aborted && !disposed) {
      problem = false
      known = got.revision
      total = got.total
      days = got.days
      say(
        restarted
          ? 'The history changed, so it starts again at the top.'
          : got.clips.length
            ? ''
            : query || kind
              ? 'No clip matches.'
              : 'No shared clips yet.'
      )
      restarted = false
      summarize()
      if (!query && !kind) {
        latest = got.clips[0]?.createdAt ?? null
        sharing(shell.state())
      }
    }
    return {items: got.clips, next: got.cursor}
  }

  // One refresh at a time: a burst of changes asks once more after the one that runs (Contract 5.2).
  function refresh() {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await list.refresh()
        } while (again && !disposed)
      } finally {
        running = null
      }
    })()
    return running
  }

  // The portal's state names no revision: one row of the door says it.
  async function peek() {
    if (peeking || !shell.online()) return
    peeking = true
    try {
      const got = await shell.engine.call('clipboard.page', {query: null, before: null, limit: 1}, {once: true})
      if (!disposed && got?.revision !== undefined && got.revision !== known) await refresh()
    } catch {
      // The next state asks again.
    } finally {
      peeking = false
    }
  }

  // Today's read of the portal, piece by piece.
  async function bytes(clip, signal) {
    // A Blob of many pieces may lie on the disk of the browser, so no one array holds the file.
    const pieces = []
    let offset = 0
    while (offset < clip.size) {
      const got = await shell.today('clips', {op: 'read', id: clip.id, offset}, signal)
      signal.throwIfAborted()
      const data = atob(
        String(got?.bytes ?? '')
          .replaceAll('-', '+')
          .replaceAll('_', '/')
      )
      if (got.id !== clip.id || got.offset !== offset || data.length !== Math.min(clip.size - offset, PIECE))
        throw Error('invalid')
      const piece = new Uint8Array(data.length)
      for (let i = 0; i < data.length; i++) piece[i] = data.charCodeAt(i)
      pieces.push(new Blob([piece]))
      offset += data.length
      say(size(offset) + ' of ' + size(clip.size))
    }
    return new Blob(pieces, {type: plays(clip) ? clip.mime : 'application/octet-stream'})
  }
  // The text of a clip. The portal copies only where sharing is still on, which today's list says.
  async function text(clip, signal) {
    if (!app) {
      const got = await shell.today('clips', {op: 'list'}, signal)
      if (got?.enabled !== true) throw Error('off')
    }
    return new Blob([clip.text], {type: 'text/plain'})
  }
  // The write starts inside the press, for a browser that asks for one, and takes the data when it is there.
  async function put(type, data, plain) {
    data.catch(nothing)
    if (globalThis.ClipboardItem && clipboard?.write) return clipboard.write([new ClipboardItem({[type]: data})])
    if (plain === undefined || !clipboard?.writeText) throw Error('no_clipboard')
    await data
    return clipboard.writeText(plain)
  }
  function preview(clip, blob) {
    if (shown) URL.revokeObjectURL(shown)
    shown = URL.createObjectURL(blob)
    const stage = make('div', 'clip-stage')
    const media = /** @type {any} */ (make(clip.kind === 'image' ? 'img' : clip.kind))
    if (clip.kind === 'image') media.alt = clip.name
    else media.controls = true
    media.src = shown
    stage.append(media)
    shell.modal(stage, {title: clip.name, size: 'large'})
  }
  function save(clip, blob) {
    const link = /** @type {HTMLAnchorElement} */ (make('a'))
    link.href = URL.createObjectURL(blob)
    link.download = clip.name
    link.click()
    clock.sleep(10000).then(() => URL.revokeObjectURL(link.href))
    say('Download started.')
  }

  async function act(clip, mode) {
    if (busy) return say('Wait for the current transfer to finish.')
    const mine = (busy = new AbortController()),
      {signal} = mine,
      plain = clip.kind === 'text'
    stop.hidden = plain
    try {
      if (mode === 'copy' && plain) {
        await put('text/plain', text(clip, signal), clip.text)
        say('Text copied.')
      } else if (mode === 'copy') {
        if (app) await files.copyImage(clip)
        else await put('image/png', bytes(clip, signal).then(asPNG))
        say('Image copied.')
      } else if (mode === 'preview') {
        preview(clip, app ? await files.preview(clip, signal) : await bytes(clip, signal))
        say('')
      } else if (app) await files.download(clip)
      else save(clip, await bytes(clip, signal))
    } catch {
      if (!signal.aborted && !disposed)
        say(mode === 'copy' ? 'Luma could not copy this clip.' : 'Luma could not read this file.')
    } finally {
      if (busy === mine) {
        busy = null
        stop.hidden = true
      }
    }
  }

  // One confirmation before a change that every device of the account sees.
  function confirm(words, word, run, back = nothing) {
    void (
      /** @type {any} */ (window).LumaModal.confirm({
        title: words,
        action: word,
        danger: true,
        fill: sheet => {
          question = sheet
        },
        run: async () => {
          try {
            await run()
          } catch {
            back()
            if (!disposed) say('That did not work. Try again.')
          }
        }
      }).then(done => {
        if (!done) back()
      })
    )
  }
  function gone(id) {
    list.remove(id)
    total = Math.max(0, total - 1)
    summarize()
    say('Clip deleted.')
  }
  const remove = clip =>
    confirm('Delete this clip? It goes from every device of this account.', 'Delete for everyone', async () => {
      try {
        await shell.today('clipboard', {delete: clip.id})
      } catch (error) {
        if (/** @type {any} */ (error)?.status !== 404) throw error
      }
      if (!disposed) gone(clip.id)
    })
  const clear = () =>
    confirm('Remove all clips? They go from every device of this account.', 'Clear for everyone', async () => {
      await shell.today('clipboard', {clear: true})
      if (!disposed) await list.search(field.value())
    })
  function keep(select) {
    const next = Number(select.value)
    if (!DAYS.has(next) || next === days) return
    const send = async () => {
      await shell.today('clipboard', {retentionDays: next})
      days = next
      if (!disposed) await refresh()
    }
    const back = () => {
      select.value = String(days)
    }
    // A shorter time deletes what is older, so it is confirmed first.
    if (next && (!days || next < days))
      confirm('Delete clips older than ' + next + ' days from every device?', 'Keep ' + DAYS.get(next), send, back)
    else
      send().catch(() => {
        back()
        if (!disposed) say('That did not work. Try again.')
      })
  }

  function row(clip) {
    const plain = clip.kind === 'text'
    const item = make('article', 'clip-row')
    const body = make('div', 'clip-body')
    const title = make('div', 'clip-title', plain ? clip.text : clip.name)
    title.dir = 'auto'
    const meta = make(
      'small',
      '',
      (plain ? KINDS.text : size(clip.size)) + ' · ' + (names.get(clip.device) ?? 'Your device')
    )
    const at = new Date(clip.createdAt)
    if (Number.isFinite(+at)) {
      const when = /** @type {HTMLTimeElement} */ (make('time'))
      when.dateTime = at.toISOString()
      when.textContent = at.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})
      meta.append(' · ', when)
    }
    body.append(title, meta)
    const acts = make('div', 'clip-acts')
    const name = plain ? clip.text.slice(0, 60) : clip.name
    const add = (word, run) => {
      const node = button('', word, run)
      node.setAttribute('aria-label', word + ' · ' + name)
      acts.append(node)
    }
    // A file in the app goes by what the shell handed in, and in the portal by today's read.
    const has = way => (app ? typeof files?.[way] === 'function' : whole(clip))
    if (plain) add('Copy', () => act(clip, 'copy'))
    else {
      if (plays(clip) && has('preview')) add('Preview', () => act(clip, 'preview'))
      if (
        clip.kind === 'image' &&
        plays(clip) &&
        has('copyImage') &&
        (app || (globalThis.ClipboardItem && clipboard?.write))
      )
        add('Copy image', () => act(clip, 'copy'))
      if (has('download')) add('Download', () => act(clip, 'download'))
    }
    if (app) add('Delete', () => remove(clip))
    item.append(body, acts)
    return item
  }

  const field = searchField({
    label: 'Search clips',
    search: query => list.search(query),
    show: nothing,
    clock,
    document
  })
  /** @type {HTMLSelectElement|null} */
  let select = null
  tools.append(field.element)
  if (app) {
    const kept = make('label', 'clip-keep', 'Keep clips for ')
    const choice = (select = /** @type {HTMLSelectElement} */ (make('select')))
    for (const [value, word] of DAYS) {
      const option = /** @type {HTMLOptionElement} */ (make('option', '', word))
      option.value = String(value)
      choice.append(option)
    }
    choice.addEventListener('change', () => keep(choice))
    kept.append(choice)
    tools.append(kept, button('clip-clear', 'Clear', clear))
  }
  const line = make('div', 'clip-line')
  line.append(status, stop)
  const filters = make('div', 'clip-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Filter by kind')
  for (const [value, word] of FILTERS) {
    const tab = button('', word, () => {
      kind = value
      for (const other of filters.children) other.setAttribute('aria-pressed', String(other === tab))
      list.search(field.value()).catch(nothing)
    })
    tab.setAttribute('aria-pressed', String(value === kind))
    filters.append(tab)
  }
  // Whether this computer shares, when the last copy came, and what a press may add.
  const here = make('div', 'clip-here')
  const words = make('span')
  /** @type {string|null} */
  let latest = null
  /** @type {string} */
  let drawn = ''
  const send = async (op, data) => {
    try {
      await shell.today(op, data)
      if (!disposed) await refresh()
    } catch (error) {
      if (!disposed) say(/** @type {any} */ (error)?.message || 'That did not work. Try again.')
    }
  }
  // The browser asks its own permission at the press.
  async function paste() {
    let text
    try {
      text = await clipboard.readText()
    } catch {
      return say('The browser did not let Luma read its clipboard.')
    }
    if (!text?.trim()) return say('There is no text to paste.')
    say('')
    await (app ? send('clipboard', {paste: text}) : send('clips', {op: 'paste', text}))
  }
  function sharing(state) {
    const local = app && state?.self === 'mac'
    const on = !!(state?.clipSync && state.profile?.autoClip),
      held = local && !!state?.clipHeld,
      browser = state?.clipPaste
    const stamp = JSON.stringify([local, on, held, browser, latest])
    if (stamp === drawn) return
    drawn = stamp
    const at = latest ? new Date(latest) : null
    const last =
      at && Number.isFinite(+at)
        ? ' Last copy ' + at.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) + '.'
        : ''
    const parts = []
    if (local) {
      const label = make('label', 'clip-switch')
      const box = /** @type {HTMLInputElement} */ (make('input'))
      box.type = 'checkbox'
      box.checked = on
      box.addEventListener('change', () => void send('clipboard', {auto: box.checked}))
      words.textContent =
        (on ? 'Sharing what you copy on this computer is on.' : 'Sharing what you copy on this computer is off.') + last
      label.append(box, words)
      parts.push(label)
    } else if (browser !== undefined) {
      words.textContent = browser
        ? 'Sharing is on for your computer.' + last
        : 'Sharing is off for your computer. Turn it on there.'
      parts.push(words)
      if (browser) parts.push(button('clip-paste', 'Paste', () => void paste()))
    }
    if (held) {
      const kept = make('p', 'clip-held', '1 copy kept on this Mac because it looks private ')
      kept.append(button('clip-share-held', 'Share', () => void send('clipboard', {shareHeld: true})))
      parts.push(kept)
    }
    here.replaceChildren(...parts)
  }
  root.append(head, here, tools, filters, line, box)
  host.append(root)
  named(shell.state())
  sharing(shell.state())

  const list = createList(box, {
    label: 'Clipboard history',
    page,
    key: clip => clip.id,
    row,
    height: ROW_PX,
    empty: '',
    document
  })

  return {
    update(state, next) {
      if (disposed) return
      files = next?.files ?? null
      named(state)
      sharing(state)
      if (place) {
        const to = place
        place = null
        list.restore({...to, query: field.value()}).catch(nothing)
        return
      }
      // Sharing was off or Luma offline: the next state asks again, one request at a time.
      if (problem) {
        if (retrying) return
        retrying = true
        list
          .search(field.value())
          .catch(nothing)
          .finally(() => {
            retrying = false
          })
        return
      }
      // A revision that moved on asks for the first page again, and the row in view stays.
      const revision = state?.clipRevision
      if (revision === undefined) void peek()
      else if (revision !== told) {
        told = revision
        if (known !== null && revision !== known) refresh().catch(nothing)
      }
    },
    park() {
      question?.close()
      place = list.place()
    },
    dispose() {
      disposed = true
      question?.close()
      busy?.abort()
      if (shown) URL.revokeObjectURL(shown)
      field.dispose()
      list.dispose()
      root.remove()
    }
  }
}
