// @ts-check
// Contract 5.15, part 4: the chip of a cited source, and the one modal that shows what stands behind a citation or
// a file card. It asks chats.source or chats.artefact by the opaque id and shows the answer in the viewer of its
// type. A path or a name that only a text holds is no source: it gets no chip and nothing is asked for it. Every
// text of a value is written with textContent.
import {drawHtml, plainText, readHtml} from './html-reader.js'
import {loadingShell} from './loading-shell.js'
import {button, element, linkStyle} from './request-card.js'

const KINDS = {
  note: 'Note',
  media: 'Recording',
  file: 'File',
  artefact: 'File',
  web: 'Web page',
  'universe-entry': 'Universe entry',
  chat: 'Chat'
}
const BLOCKERS = {
  offline: 'The machine that has this source is offline.',
  changed: 'This source changed since it was read. The version that was read cannot be shown.',
  revoked: 'Access to this source was revoked.'
}
const GONE = 'This item is not available'
const NO_VIEWER = 'Preview unavailable for this file type'
// The door gives at most 64,000 characters or 262,144 bytes for one read, whatever is asked.
const STEP = 262_144
// A picture, a PDF and a recording are shown whole, up to this size.
const WHOLE_MOST = 32 * 1024 * 1024
const WHOLE = ['image', 'pdf', 'audio', 'video']
// The address is in a name of its own: the file is made by the build of the assets.
const PDF_CORE = '/pdf-core.js'

// The viewers of today and the player, loaded at their first use. A test hands in its own.
const PARTS = {
  player: async () => (await import('./media-player.js')).createPlayer,
  table: async () => (await import('./table-preview.js')).mountTable,
  rich: async () => (await import('./chat-rich.js')).renderRich,
  pdf: () => import(PDF_CORE),
  clock: undefined,
  DOMParser: undefined
}

const count = number => number.toLocaleString('en-US')
const isPath = text => /^(?:~|\.{1,2})?[\\/]|^[A-Za-z]:\\/.test(text)
// A full path is never what a person reads: the name of the file stands for it.
const named = text => (typeof text === 'string' && text ? (isPath(text) ? text.split(/[\\/]/).pop() : text) : null)
const titleOf = value => named(value.title) ?? named(value.name)

// Which door answers for a value, or null for one that is no source.
const entryOf = source =>
  !source ||
  typeof source !== 'object' ||
  typeof source.id !== 'string' ||
  !source.id ||
  !Object.hasOwn(KINDS, source.kind)
    ? null
    : source.kind === 'artefact' && 'state' in source
      ? 'chats.artefact'
      : 'chats.source'

function typeOf(mime, name) {
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''
  if (mime === 'application/pdf') return 'pdf'
  if (/^image\/(?:png|jpeg|gif|webp)$/.test(mime)) return 'image'
  if (/^audio\/(?:mpeg|mp4|x-m4a|wav|x-wav|ogg|flac|webm)$/.test(mime)) return 'audio'
  if (/^video\/(?:mp4|quicktime|webm|ogg)$/.test(mime)) return 'video'
  if (mime === 'text/html' || ending === 'html' || ending === 'htm') return 'html'
  if (mime === 'text/markdown' || ending === 'md' || ending === 'markdown') return 'markdown'
  if (mime === 'text/csv' || mime === 'application/json' || ending === 'csv' || ending === 'json') return 'table'
  return mime.startsWith('text/') ? 'text' : 'none'
}

function bytesOf(base64url) {
  const binary = atob(base64url.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

// Where the person was: focus, caret and the scroll of every box around it.
function place(document, returnTo) {
  const view = document.defaultView
  const focused = returnTo ?? document.activeElement
  const caret = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null
  const scrolled = []
  for (let node = focused; node; node = node.parentNode)
    if (node.scrollTop || node.scrollLeft) scrolled.push([node, node.scrollTop, node.scrollLeft])
  const [x, y] = [view?.scrollX, view?.scrollY]
  return () => {
    if (focused?.isConnected) {
      focused.focus({preventScroll: true})
      if (caret) focused.setSelectionRange(...caret)
    }
    for (const [node, top, left] of scrolled) {
      node.scrollTop = top
      node.scrollLeft = left
    }
    if (typeof x === 'number') view.scrollTo(x, y)
  }
}

/**
 * The chip of one source. number is the place of the citation in the sources of its turn plus one, from the caller.
 * A press calls preview(CITATION, the chip). A value that is no citation gets no chip.
 * @param {any} citation
 * @param {{preview: (citation: any, chip: any) => unknown, number?: number|null, document?: any}} options
 * @returns {any}
 */
export function chip(citation, {preview, number = null, document = globalThis.document}) {
  if (entryOf(citation) !== 'chats.source') return null
  linkStyle(document)
  const name = titleOf(citation) ?? KINDS[citation.kind]
  const made = button(document, number === null ? name : String(number), () => preview(citation, made))
  made.classList.add('luma-reference-chip')
  made.setAttribute('aria-label', number === null ? `Source: ${name}` : `Source ${number}: ${name}`)
  made.setAttribute('aria-haspopup', 'dialog')
  return made
}

/**
 * @param {any} source a CITATION or a RESULTCARD of kind artefact. Any other value opens nothing and asks nothing.
 * @param {{client: any, shell: any, chat: string, turn: string, returnTo?: any, parts?: any}} options
 * @returns {() => void}
 */
export function openSource(source, {client, shell, chat, turn, returnTo = null, parts = {}}) {
  const entry = entryOf(source)
  if (!entry) return () => {}
  const document = returnTo?.ownerDocument ?? globalThis.document
  const view = {...PARTS, ...parts}
  const at = source.at ?? null
  const restore = place(document, returnTo)
  linkStyle(document)

  const root = element(document, 'section', 'luma-source')
  const heading = element(document, 'h2', '', 'Source')
  const shut = button(document, 'Close', () => close())
  shut.setAttribute('aria-label', 'Close source')
  const status = element(document, 'p', 'luma-source-status')
  status.setAttribute('role', 'status')
  const stage = element(document, 'div', 'luma-source-stage')
  const more = button(document, 'Load more', () => next())
  more.hidden = true
  root.setAttribute('aria-label', 'Source')
  root.append(heading, shut, status, stage, more)

  const stop = new AbortController()
  const clean = []
  let closed = false
  const unmount = shell.modal(root)
  function close() {
    if (closed) return
    closed = true
    stop.abort()
    for (const run of clean.splice(0)) run()
    unmount()
    root.remove()
    restore()
  }
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  })
  // The shell's own way of closing its dialog ends this one too.
  root.closest('dialog')?.addEventListener('close', close)
  shut.focus({preventScroll: true})

  // What was read: the positions count characters where text came and bytes where bytes did.
  /** @type {any} */
  let head = null
  /** @type {any} */
  let viewer = null
  let type = 'none'
  let from = 0,
    to = 0,
    length = 0
  let text = '',
    binary = false,
    reading = false
  const chunks = []
  const decoder = new TextDecoder()
  const paged = () => !WHOLE.includes(type) && type !== 'none'

  const ask = start =>
    client.call(entry, {chat, turn, id: source.id, from: start, to: start + STEP}, {signal: stop.signal})

  function take(answer) {
    if (!head) {
      head = answer
      binary = answer.bytes !== null
      from = answer.from
      const name = answer.name ?? source.name ?? ''
      type = typeOf(answer.mime, name)
      // A recording that came as text is its transcript.
      if (!binary && WHOLE.includes(type)) type = 'text'
      const title = titleOf(answer) ?? titleOf(source) ?? 'Source'
      heading.textContent = title
      root.setAttribute('aria-label', `Source: ${title}`)
    }
    if (binary) {
      const bytes = bytesOf(answer.bytes)
      if (paged()) text += decoder.decode(bytes, {stream: true})
      else chunks.push(bytes)
    } else text += answer.text
    // An answer that brings nothing more is the end.
    length = answer.to > to ? answer.length : answer.to
    to = answer.to
  }

  function say(extra = '') {
    const lines = []
    if (head && head.newest !== null) lines.push('This is the version that was read. The item has changed since.')
    const left = length - (to - from)
    if (paged() && left > 0) {
      const unit = binary ? 'bytes' : 'characters'
      lines.push(`${count(to - from)} of ${count(length)} ${unit} are shown. ${count(left)} are not loaded.`)
    }
    if (extra) lines.push(extra)
    status.textContent = lines.join(' ')
    more.hidden = !paged() || to >= length
  }

  // A blocker is named. What was read before stays only where the machine is merely out of reach.
  function blocked(state) {
    if (state === 'offline' && viewer) return say(`${BLOCKERS.offline} What is shown was read before.`)
    for (const run of clean.splice(0)) run()
    viewer = null
    stage.replaceChildren()
    more.hidden = true
    if (state === 'not_found') {
      // Nothing of an item that this account may not see, its title included.
      heading.textContent = GONE
      root.setAttribute('aria-label', GONE)
      status.textContent = ''
    } else status.textContent = BLOCKERS[state] ?? `This source cannot be read (${state}).`
  }

  const toggle = (word, on, flip) => {
    const made = button(document, word, () => {
      on = !on
      made.setAttribute('aria-pressed', String(on))
      flip(on)
    })
    made.setAttribute('aria-pressed', String(on))
    return made
  }
  const box = name => {
    const made = element(document, 'div', name)
    made.tabIndex = 0
    Object.assign(made.style, {maxHeight: '60vh', overflow: 'auto', position: 'relative'})
    // More is read as the reader comes to the end.
    made.addEventListener('scroll', () => {
      if (made.scrollTop + made.clientHeight >= made.scrollHeight - 200) next()
    })
    return made
  }

  // Text by lines, with the cited ones marked and brought into view once.
  function reader() {
    const node = box('luma-source-text')
    node.setAttribute('role', 'region')
    node.setAttribute('aria-label', 'Source text')
    Object.assign(node.style, {whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace'})
    let placed = false
    const cited = (index, start, end) => {
      if (at?.lines) return from === 0 && index + 1 >= at.lines[0] && index + 1 <= at.lines[1]
      const range = !binary && at?.range?.[1] !== null ? at?.range : null
      return !!range && start < range[1] && (end > range[0] || start >= range[0])
    }
    return {
      node,
      update() {
        let start = from
        /** @type {any} */
        let first = null
        node.replaceChildren(
          ...text.split('\n').map((words, index) => {
            const marked = cited(index, start, start + words.length)
            const line = element(document, marked ? 'mark' : 'div', 'luma-source-line', `${words}\n`)
            if (from === 0) line.dataset.line = String(index + 1)
            if (marked) {
              line.style.display = 'block'
              first ??= line
            }
            start += words.length + 1
            return line
          })
        )
        if (first && !placed) {
          placed = true
          node.scrollTop = first.offsetTop
        }
        return at?.lines && !placed && to < length ? 'The cited lines are further on.' : ''
      }
    }
  }

  // Two views of one text behind one button.
  function pair(word, first, second, startSecond, show) {
    const node = element(document, 'div', 'luma-source-pair')
    second.hidden = !startSecond
    first.hidden = startSecond
    const flip = toggle(word, startSecond, on => {
      first.hidden = on
      second.hidden = !on
      show?.(on)
    })
    node.append(flip, first, second)
    return node
  }

  async function markdown() {
    const lines = reader()
    const formatted = box('luma-source-rich')
    /** @type {any} */
    let render = null
    const draw = async () => {
      render ??= await view.rich()
      if (!closed) render(formatted, text)
    }
    // A citation of a place opens at that place, in the text as it was written.
    const startFormatted = at === null
    if (startFormatted) await draw()
    const node = pair('Formatted', lines.node, formatted, startFormatted, on => on && draw())
    return {
      node,
      update() {
        if (!formatted.hidden) draw()
        return lines.update()
      }
    }
  }

  function html() {
    const formatted = box('luma-source-html')
    const plain = element(document, 'pre', 'luma-source-plain')
    plain.style.whiteSpace = 'pre-wrap'
    plain.tabIndex = 0
    return {
      node: pair('Plain text', formatted, plain, false),
      update() {
        const blocks = readHtml(text, {partial: from > 0 || to < length, DOMParser: view.DOMParser})
        drawHtml(formatted, blocks)
        plain.textContent = plainText(blocks)
        return ''
      }
    }
  }

  // The table of today once the whole text is here. Until then, and for a text that is no table, the text.
  async function table() {
    const mount = await view.table()
    const node = box('luma-source-table')
    const raw = element(document, 'pre', '')
    raw.style.whiteSpace = 'pre-wrap'
    node.append(raw)
    let mounted = false
    const name = head.name ?? source.name ?? ''
    const ending = head.mime === 'application/json' ? '.json' : '.csv'
    return {
      node,
      update() {
        raw.textContent = text
        if (mounted || from > 0 || to < length) return ''
        mounted = true
        clean.push(mount(raw, /\.(?:csv|json)$/i.test(name) ? name : `data${ending}`, text))
        return ''
      }
    }
  }

  const blob = () => new Blob(chunks, {type: head.mime})

  function image() {
    const node = element(document, 'img', 'luma-source-image')
    const address = URL.createObjectURL(blob())
    clean.push(() => URL.revokeObjectURL(address))
    node.alt = heading.textContent
    node.style.maxWidth = '100%'
    node.src = address
    return {node}
  }

  async function media() {
    const createPlayer = await view.player()
    const player = createPlayer({kind: type, label: heading.textContent, source: blob(), duration: null})
    clean.push(() => player.dispose())
    if (at?.time) player.seek(at.time[0])
    return {node: player.element}
  }

  // One page at a time on a canvas: no script, no form, no link, no font and no request of the file's own.
  async function pdf() {
    const lib = await view.pdf()
    lib.GlobalWorkerOptions.workerSrc = '/pdf-worker.js'
    const task = lib.getDocument({
      data: new Uint8Array(await blob().arrayBuffer()),
      isEvalSupported: false,
      useWasm: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      enableXfa: false,
      maxImageSize: 16_000_000,
      stopAtErrors: true
    })
    clean.push(() => task.destroy().catch(() => {}))
    const file = await task.promise
    const node = element(document, 'div', 'luma-source-pdf')
    const paper = box('luma-source-paper')
    const where = element(document, 'span', '')
    let page = 0,
      serial = 0
    /** @type {any} */
    let rendering = null
    async function show(number) {
      if (number < 1 || number > file.numPages || closed) return
      const mine = ++serial
      rendering?.cancel()
      page = number
      previous.disabled = page === 1
      following.disabled = page === file.numPages
      where.textContent = `Page ${page} of ${file.numPages}`
      try {
        const sheet = await file.getPage(page)
        if (mine !== serial || closed) return
        const base = sheet.getViewport({scale: 1})
        const viewport = sheet.getViewport({scale: Math.min(4, 1600 / Math.max(base.width, base.height))})
        const canvas = element(document, 'canvas', '')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        canvas.style.maxWidth = '100%'
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', where.textContent)
        rendering = sheet.render({canvas, viewport, annotationMode: lib.AnnotationMode.DISABLE})
        await rendering.promise
        if (mine === serial && !closed) paper.replaceChildren(canvas)
      } catch {
        if (mine === serial && !closed) paper.replaceChildren(element(document, 'p', '', 'This page cannot be shown.'))
      }
    }
    const previous = button(document, 'Previous page', () => show(page - 1))
    const following = button(document, 'Next page', () => show(page + 1))
    node.append(previous, where, following, paper)
    await show(Math.min(file.numPages, Math.max(1, at?.page ?? 1)))
    return {node}
  }

  const VIEWERS = {text: reader, markdown, html, table, image, audio: media, video: media, pdf}

  async function next() {
    if (reading || closed || !viewer || !paged() || to >= length) return
    reading = true
    more.disabled = true
    let answer
    try {
      answer = await ask(to)
    } catch (error) {
      if (error.code === 'closed') close()
      else if (!closed) say('Luma could not read more of this source. Try again.')
      return
    } finally {
      reading = false
      more.disabled = false
    }
    if (closed) return
    if (answer.state !== 'ok') return blocked(answer.state)
    take(answer)
    say(viewer.update?.())
  }

  async function begin() {
    const skeleton = loadingShell(stage, {label: 'Loading source', rows: 4, document, clock: view.clock})
    const stopped = state => {
      skeleton.cancel()
      blocked(state)
    }
    try {
      let answer = await ask(at?.range?.[0] ?? 0)
      if (closed) return
      if (answer.state !== 'ok') return stopped(answer.state)
      take(answer)
      if (type === 'none' || (WHOLE.includes(type) && length > WHOLE_MOST)) {
        const words = type === 'none' ? NO_VIEWER : 'This file is too large to preview here.'
        skeleton.ready(element(document, 'p', 'luma-source-none', words))
        return say()
      }
      // What is shown whole is read to its end first, under the one skeleton.
      while (WHOLE.includes(type) && to < length) {
        status.textContent = `Reading ${count(to)} of ${count(length)} bytes`
        answer = await ask(to)
        if (closed) return
        if (answer.state !== 'ok') return stopped(answer.state)
        take(answer)
      }
      const made = await VIEWERS[type]()
      if (closed) return
      viewer = made
      const extra = viewer.update?.()
      skeleton.ready(viewer.node)
      say(extra)
    } catch (error) {
      if (error.code === 'closed') return close()
      if (closed) return
      // A read that failed is no blocker: what was read is dropped, and the person may try again.
      for (const run of clean.splice(0)) run()
      head = viewer = null
      text = ''
      chunks.length = to = from = length = 0
      status.textContent = ''
      skeleton.fail('Luma could not read this source.', begin)
    }
  }
  begin()
  return close
}
