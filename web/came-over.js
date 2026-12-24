// @ts-check
// What came across at the first start of v1 (Contract 6.1, the report; 6.6, WHERE THE KEY LIES; 6.9, OLD WEB CHATS
// THAT ARE LOCKED). Three parts of a page: the entry 'From before the update' of Storage, the one notice of Home,
// and the question that a browser asks before its locked chats leave it. Nothing here removes the folder of before.
import {sizeText} from './request-card.js'

// The read entry that answers the report: null on a new computer, else {at, counts, left, waiting, bytes, folder},
// with folder, the place of the folder of before, for the owner in the app alone.
const ENTRY = 'storage.before'
const SEEN = 'luma-came-over:'
const CONSENT = 'luma-handover-consent'
const MOST = 200
const ONLY = 'It exists only in the folder of before.'

const TABLES = {
  notes: 'Notes',
  edits: 'Edits of notes',
  chats: 'Chats',
  universes: 'Universes',
  clips: 'Clips',
  files: 'Files',
  media: 'Recordings',
  drafts: 'Drafts',
  uploads: 'Uploads',
  texts: 'Other records'
}
const KINDS = {
  notes: 'Note',
  chats: 'Chat',
  clips: 'Clip',
  files: 'File',
  texts: 'Record',
  automations: 'Workflow',
  universes: 'Universe',
  usage: 'Usage record',
  providers: 'Provider setting',
  beam: 'Beam'
}
const REASONS = {
  invalid_input: 'Luma could not read it.',
  not_found: 'Its file was not there.',
  deleted: 'It was deleted before the update.',
  key_reused: 'Another item had the same ID.',
  unsupported: 'It has a form that Luma does not read.',
  needs_browser: 'It is locked, and only the browser that wrote it can open it.',
  written_later: 'An older Luma wrote it after the update.'
}
const ELSE = 'Luma could not bring it across.'

const word = (words, name) => (Object.hasOwn(words, name) ? words[name] : String(name))

function tools(document) {
  /** @returns {any} */
  const make = (tag, name = '', text = '') => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  const button = (text, run, name = '') => {
    const node = make('button', name, text)
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }
  const day = at => new Date(at).toLocaleDateString(undefined, {dateStyle: 'medium'})
  if (![...document.head.querySelectorAll('link')].some(one => one.getAttribute('href') === '/came-over.css')) {
    const link = make('link')
    link.rel = 'stylesheet'
    link.setAttribute('href', '/came-over.css')
    document.head.append(link)
  }
  return {make, button, day}
}

// The store of this browser. One that cannot be read or written holds nothing, and nothing fails over it.
function kept(store) {
  return {
    get(key) {
      try {
        return store?.getItem(key) ?? null
      } catch {
        return null
      }
    },
    set(key, value) {
      try {
        store?.setItem(key, value)
      } catch {
        // The answer then holds for this page alone.
      }
    }
  }
}
const pageStore = () => {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

function consents(store) {
  try {
    const held = JSON.parse(kept(store).get(CONSENT) ?? '{}')
    return held && typeof held === 'object' && !Array.isArray(held) ? held : {}
  } catch {
    return {}
  }
}

const read = shell => shell.engine.call(ENTRY, {})

/**
 * The entry 'From before the update' of the Storage page. Hidden on a new computer and where the entry does not
 * answer.
 * @param {any} shell
 * @param {{document?: Document, store?: any}} [parts]
 */
export function cameOverPanel(shell, parts = {}) {
  const document = parts.document ?? globalThis.document,
    store = parts.store ?? pageStore()
  const {make, day} = tools(document)
  const root = make('section', 'came-over')
  root.setAttribute('aria-label', 'From before the update')
  root.hidden = true
  let disposed = false

  function draw(before) {
    const counts = make('ul', 'came-over-counts')
    for (const [table, count] of Object.entries(before.counts ?? {}))
      if (count > 0) counts.append(make('li', '', word(TABLES, table) + ': ' + count.toLocaleString('en-US')))

    // A locked box stands under the chats that wait, and not a second time among what stayed behind.
    const waiting = before.waiting ?? []
    const left = (before.left ?? []).filter(one => one.code !== 'needs_browser' || !waiting.includes(one.place))
    const behind = make('div', 'came-over-left')
    if (left.length) {
      const list = make('ul')
      for (const one of left.slice(0, MOST)) {
        const item = make('li')
        item.append(
          make('strong', '', word(KINDS, one.class)),
          make('span', 'came-over-place', one.place),
          make('span', '', (Object.hasOwn(REASONS, one.code) ? REASONS[one.code] : ELSE) + ' ' + ONLY)
        )
        list.append(item)
      }
      behind.append(make('h3', '', 'Stayed behind: ' + left.length.toLocaleString('en-US')), list)
      if (left.length > MOST)
        behind.append(
          make(
            'p',
            '',
            (left.length - MOST).toLocaleString('en-US') +
              ' more are named in report.json in the folder of before. Each exists only in that folder.'
          )
        )
    } else behind.append(make('p', '', 'Nothing stayed behind.'))

    const chats = make('div', 'came-over-waiting')
    if (waiting.length) {
      const said = consents(store)
      chats.append(
        make(
          'p',
          '',
          (waiting.length === 1 ? 'Web chats of one browser wait' : `Web chats of ${waiting.length} browsers wait`) +
            ' to be unlocked. Open Luma’s portal in the browser where you wrote them and unlock it there. That browser asks you first, and nothing leaves it without your yes.'
        )
      )
      if (waiting.some(box => said[box] === 'no'))
        chats.append(make('p', '', 'In this browser you said no. Its chats stay locked in it, as they are.'))
    }

    const folder = make('div', 'came-over-folder')
    folder.append(
      make(
        'p',
        '',
        `Everything as it was before the update of ${day(before.at)} is kept in one folder, ${sizeText(before.bytes)}. Things you delete later in Luma are still in it.`
      )
    )
    // The place is the owner's, in the app alone: the hub answers it to nobody else.
    if (shell.surface === 'app' && before.folder) {
      const place = make('p', '', 'The folder: ')
      place.append(make('code', 'came-over-path', before.folder))
      folder.append(place)
    }

    root.replaceChildren(
      make('h2', '', 'From before the update'),
      make('p', '', 'What came across into this Luma:'),
      counts,
      behind,
      chats,
      folder
    )
    root.hidden = false
  }

  async function refresh() {
    try {
      const before = await read(shell)
      if (!disposed && before) draw(before)
    } catch {
      // Where the entry does not answer, the page has no such section.
    }
  }
  void refresh()

  return {
    element: root,
    refresh,
    dispose() {
      disposed = true
      root.remove()
    }
  }
}

/**
 * The one notice of Home after an import. It stays until the person closes it or takes its step, and never comes
 * again for that import. A new computer has none.
 * @param {any} shell
 * @param {{document?: Document, store?: any}} [parts]
 */
export function cameOverNotice(shell, parts = {}) {
  const document = parts.document ?? globalThis.document,
    store = kept(parts.store ?? pageStore())
  const {make, button} = tools(document)
  const root = make('section', 'came-over-notice')
  root.setAttribute('aria-label', 'Luma was updated')
  root.hidden = true
  let disposed = false

  async function refresh() {
    let before
    try {
      before = await read(shell)
    } catch {
      return
    }
    if (disposed || !before || store.get(SEEN + before.at)) return
    // Where the key lies in the keychain, a recovery key is the one next step (Contract 6.6). It is never forced.
    let key = false
    if (shell.surface === 'app')
      try {
        const backup = await shell.engine.call('backup.state', {})
        key = backup?.keyIn === 'keychain' && !backup.folder
      } catch {
        // Not the owner in the app: no such step.
      }
    if (disposed) return
    const done = () => {
      store.set(SEEN + before.at, '1')
      root.hidden = true
      root.replaceChildren()
    }
    const left = (before.left ?? []).length
    const step = button(key ? 'Save a recovery key' : 'See what came across', () => {
      done()
      shell.go('storage')
    })
    root.replaceChildren(
      make(
        'p',
        '',
        'Luma was updated, and what you had came across. ' +
          (left ? left.toLocaleString('en-US') + (left === 1 ? ' item' : ' items') + ' stayed behind. ' : '') +
          (key
            ? 'Your data opens on another computer only by a move, or by a backup and its recovery key. Storage has both, and the entry “From before the update”.'
            : 'Storage has the entry “From before the update”.')
      ),
      step,
      button('Close', done, 'came-over-close')
    )
    root.hidden = false
  }
  void refresh()

  return {
    element: root,
    refresh,
    dispose() {
      disposed = true
      root.remove()
    }
  }
}

/**
 * The question of a browser that holds locked chats of before (Contract 6.9, row 19). It asks once. run, the
 * hand-over, is called only after a clear yes, then and at every later visit. A no leaves the box as it is.
 * @template T
 * @param {{box: string, run: () => Promise<T>, host: any, document?: Document, store?: any}} given box is the file
 *   name of the box of this browser, host the element that takes the question
 * @returns {Promise<T | null>} what run answers, or null where the person said no
 */
export function askHandover({box, run, host, document = globalThis.document, store = pageStore()}) {
  const said = consents(store)[box]
  if (said === 'yes') return run()
  if (said === 'no') return Promise.resolve(null)
  const {make, button} = tools(document)
  return new Promise((resolve, reject) => {
    const root = make('section', 'came-over-question')
    root.setAttribute('aria-label', 'Chats from before the update')
    const answer = choice => {
      kept(store).set(CONSENT, JSON.stringify({...consents(store), [box]: choice}))
      root.remove()
      if (choice === 'yes') run().then(resolve, reject)
      else resolve(null)
    }
    root.append(
      make(
        'p',
        '',
        'This browser holds chats from before the update that only it can read. Bring them into Luma on your computer? Without your yes they stay here, locked, as they are.'
      ),
      button('Yes, bring them in', () => answer('yes')),
      button('No, leave them here', () => answer('no'))
    )
    host.append(root)
  })
}
