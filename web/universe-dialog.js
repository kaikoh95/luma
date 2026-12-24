// @ts-check
// Contract 5.21, THE PAGE: one dialog to look and to edit, for an entry, a theme and a line of an OPENED graph.
// Every dialog has one order: the title, what is known about the item, the content that scrolls, and one row of
// actions with Delete at its start and the primary action at its end. A question is the same dialog over the one
// it came from, and Cancel goes back there. A click outside comes in as cancel, like Escape (web/theme.js).
import {notePreview} from './note-rich.js'
import {noteEditor} from './note-editor.js'
import {planetDesigns, universeName, universeReferences} from './universe-client.js'
import {universeId, universeOriginalLimit} from './universe-crypto.js'
import {addIcon} from './universe-settings.js'

/** @returns {any} */
function el(tag, text = '', attrs = {}) {
  const node = document.createElement(tag)
  node.textContent = text
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}
// The app's action of a modal, plain for Cancel, primary or danger.
/** @param {string} name @param {string} variant @param {(() => unknown)|null} [run] @returns {any} */
function button(name, variant, run = null) {
  const node = el('button', name, {type: 'button', class: ('luma-modal-action ' + variant).trim()})
  node.onclick = run
  return node
}
/** @param {string} title @param {any} input @returns {any} */
function field(title, input) {
  const label = el('label')
  label.append(el('span', title), input)
  input.setAttribute('aria-label', title)
  return label
}
/** @param {string[]} names */
const list = names => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1))
/** @param {any} error */
const oneLine = error =>
  String(error?.message || '')
    .split('\n')[0]
    .trim() || 'That could not be done.'
// The machines that could read an entry after a change and could not before.
/** @param {{before: string[]|'none', after: string[]|'none'}} change */
const added = ({before, after}) =>
  before === 'none' ? [] : after === 'none' ? ['*'] : after.filter(id => !before.includes(id))
/** @type {Record<string, string>} the page of the shell for each kind of source */
const routes = {notes: 'notes', chats: 'chat', workflows: 'workflows'}
const styled = new WeakSet()

/**
 * @param {{SHELL: any, opened: any, universe: string|null, mode: 'view'|'edit', say: (text: string) => void, changed: () => void, closed?: () => void}} ports
 */
export function createUniverseDialogs({SHELL, opened, universe, mode, say, changed, closed}) {
  const reading = mode === 'view'
  /** @type {any[]} the open dialogs, the last one on top */
  const stack = []
  /** @type {any} what the first dialog was opened from */
  let origin = null
  /** @type {any} the client of this Universe */
  let client = null
  const gone = new Set()
  let disposed = false,
    turn = 0

  async function graphNow() {
    if (client) return client.snapshot()
    const root = await opened.client.snapshot()
    const own = !root.universes?.some((/** @type {any} */ space) => space.id === universe)
    client = own ? opened.client : opened.client.scoped(universe)
    return own ? root : client.snapshot()
  }
  /** @param {any} graph @param {string} id */
  const machineName = (graph, id) =>
    id === '*'
      ? 'every machine'
      : opened.devices?.().find((/** @type {any} */ row) => row.id === id)?.name ||
        graph.machines.find((/** @type {any} */ row) => row.id === id)?.name ||
        id
  /** @param {any} graph @param {string} id */
  const endName = (graph, id) =>
    (id === 'intelligence'
      ? 'Luma Intelligence'
      : id === 'system'
        ? 'System'
        : id.startsWith('theme:')
          ? graph.themes.find((/** @type {any} */ row) => row.id === id.slice(6))?.title
          : id.startsWith('machine:')
            ? machineName(graph, id.slice(8))
            : graph.entries.find((/** @type {any} */ row) => row.id === id)?.title) || 'a removed item'

  // One dialog: preview, editor or confirm. It is filled by its caller and then shown by ready.
  /** @param {{kind: string, title: string, form?: boolean}} options @returns {any} */
  function sheet({kind, title, form = false}) {
    if (!styled.has(document)) {
      styled.add(document)
      document.head.append(el('link', '', {rel: 'stylesheet', href: '/universe-dialog.css'}))
    }
    const dialog = el('dialog', '', {class: 'universe-dialog', 'data-kind': kind, 'aria-label': title})
    const dismiss = el('button', '', {type: 'button', 'aria-label': 'Close'})
    const shell = /** @type {any} */ (window)
    shell.LumaModal.header(dialog, title, {dismiss})
    const heading = dialog.querySelector('h2')
    heading.tabIndex = -1
    const frame = el(form ? 'form' : 'div', '', {class: 'universe-dialog-frame'})
    const meta = el('div', '', {class: 'universe-dialog-meta'})
    const body = el('div', '', {class: 'universe-dialog-body'})
    const content = el('div', '', {class: 'universe-dialog-content'})
    const issue = el('p', '', {role: 'alert'})
    const actions = el('footer', '', {class: 'universe-dialog-actions'})
    body.append(content)
    frame.append(meta, body, issue, actions)
    dialog.append(frame)
    // A line under the head and over the actions only where content lies beyond it.
    const lines = () => {
      dialog.toggleAttribute('data-above', body.scrollTop > 0)
      dialog.toggleAttribute('data-below', body.scrollTop + body.clientHeight < body.scrollHeight - 1)
    }
    // The room that an on-screen keyboard leaves: the dialog is held to it, so its actions stay in reach.
    const room = () => {
      const view = window.visualViewport
      if (view) dialog.style.setProperty('--universe-dialog-room', Math.round(view.height) + 'px')
    }
    const sizes = new window.ResizeObserver(lines)
    sizes.observe(body)
    sizes.observe(content)
    body.addEventListener('scroll', lines)
    window.visualViewport?.addEventListener('resize', room)
    /** @type {any} */
    const it = {dialog, heading, meta, body, content, issue, actions, frame, lines, kind}
    Object.assign(it, {dirty: false, busy: false, from: document.activeElement, closing: []})
    it.stop = () => {
      sizes.disconnect()
      window.visualViewport?.removeEventListener('resize', room)
    }
    dismiss.onclick = () => void leave(it)
    dialog.addEventListener('cancel', (/** @type {Event} */ event) => {
      event.preventDefault()
      void leave(it)
    })
    dialog.addEventListener('close', () => drop(it))
    dialog.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== 'Tab') return
      const stops = [...dialog.querySelectorAll('a[href],button,input,select,textarea')].filter(
        node => !node.disabled && node.tabIndex !== -1 && !node.closest('[hidden]')
      )
      const [first, last] = event.shiftKey ? [stops.at(-1), stops[0]] : [stops[0], stops.at(-1)]
      const at = document.activeElement
      if (!first || (at !== last && dialog.contains(at) && !(event.shiftKey && at === heading))) return
      event.preventDefault()
      first.focus()
    })
    for (const under of stack) under.dialog.setAttribute('data-under', '')
    stack.push(it)
    document.body.append(dialog)
    dialog.showModal()
    room()
    return it
  }
  /** @param {any} it @param {any} [target] */
  function ready(it, target) {
    it.lines()
    ;(target || it.heading).focus()
    return it
  }
  // Takes a dialog and all that lie over it away.
  /** @param {any} it */
  function end(it) {
    const at = stack.indexOf(it)
    if (at < 0) return false
    for (const one of stack.splice(at).reverse()) {
      one.stop()
      if (one.dialog.open) one.dialog.close()
      one.dialog.remove()
      for (const run of one.closing) run()
    }
    return true
  }
  // ... and the focus goes back: into the dialog under it, or to what the first one was opened from.
  /** @param {any} it */
  function drop(it) {
    if (!end(it)) return
    const top = stack.at(-1)
    if (top) {
      top.dialog.removeAttribute('data-under')
      ;(it.from?.isConnected && top.dialog.contains(it.from) ? it.from : top.heading).focus()
      return
    }
    if (origin?.isConnected) origin.focus()
    origin = null
    closed?.()
  }
  // One press is one run. What it throws stands in the dialog.
  /** @param {any} it @param {() => unknown} run */
  const guarded = (it, run) => async () => {
    if (it.busy) return
    it.busy = true
    it.issue.textContent = ''
    try {
      await run()
    } catch (error) {
      if (stack.includes(it)) it.issue.textContent = oneLine(error)
    } finally {
      it.busy = false
    }
  }
  // A question in the same style. Delete stands at the start with Cancel beside it, any other action at the end.
  // run may throw: the question stays. again() of run fills it anew.
  /**
   * @param {{title: string, action: string, variant?: string, fill: (it: any) => unknown, run?: (again: () => unknown) => unknown}} options
   * @returns {Promise<boolean>}
   */
  function confirm({title, action, variant = 'danger', fill, run}) {
    return new Promise(done => {
      const it = sheet({kind: 'confirm', title})
      let answer = false
      it.closing.push(() => done(answer))
      const draw = async () => {
        it.content.replaceChildren()
        await fill(it)
        it.lines()
      }
      const cancel = button('Cancel', '', () => drop(it))
      const go = button(
        action,
        variant,
        guarded(it, async () => {
          await run?.(draw)
          answer = true
          drop(it)
        })
      )
      it.actions.append(...(variant === 'danger' ? [go, cancel] : [cancel, go]))
      void guarded(it, draw)().then(() => stack.includes(it) && ready(it, cancel))
    })
  }
  /** @param {string[]} lines */
  const saying = lines => (/** @type {any} */ it) => it.content.append(...lines.map(line => el('p', line)))
  // The person wants out of this dialog: unsaved words are asked about first.
  /** @param {any} it */
  async function leave(it) {
    if (it.busy || stack.at(-1) !== it) return
    if (it.dirty && !(await discard())) return
    drop(it)
  }
  const discard = () =>
    confirm({
      title: 'Discard unsaved changes?',
      action: 'Discard',
      fill: saying(['What you changed here has not been saved.'])
    })

  // The entries that more machines could read after a change, each with those machines.
  /** @param {unknown} change @returns {Promise<{id: string, machines: string[]}[]>} */
  async function widened(change) {
    const effect = await client.effect(change)
    return Object.keys(effect)
      .map(id => ({id, machines: added(effect[id])}))
      .filter(row => row.machines.length)
  }
  /** @param {any} graph @param {{id: string, machines: string[]}[]} wide */
  const wideLines = (graph, wide) =>
    wide.map(
      row =>
        '“' +
        (graph.entries.find((/** @type {any} */ entry) => entry.id === row.id)?.title || 'An entry') +
        '” can then also be used on ' +
        list(row.machines.map(id => machineName(graph, id))) +
        '.'
    )

  // Cancel and Save, and Delete for what exists. Save closes the editor and tells the page.
  /** @param {any} it @param {{save: () => unknown, remove?: (() => unknown)|null, removeWord?: string, after?: () => unknown}} options */
  function editing(it, {save, remove, removeWord = 'Delete', after}) {
    const submit = guarded(it, async () => {
      if ((await save()) === false) return
      it.dirty = false
      drop(it)
      changed()
      after?.()
    })
    it.frame.onsubmit = (/** @type {Event} */ event) => {
      event.preventDefault()
      return submit()
    }
    for (const type of ['input', 'change'])
      it.frame.addEventListener(type, () => {
        it.dirty = true
      })
    if (remove) it.actions.append(button(removeWord, 'danger', guarded(it, remove)))
    it.actions.append(
      button('Cancel', '', () => void leave(it)),
      el('button', 'Save', {type: 'submit', class: 'luma-modal-action primary'})
    )
  }
  // After a Delete: everything closes and the page draws anew.
  function deleted() {
    for (const it of stack) it.dirty = false
    if (stack[0]) drop(stack[0])
    changed()
  }

  /** @param {any} graph @param {string} id */
  function entryPreview(graph, id) {
    const entry = graph.entries.find((/** @type {any} */ row) => row.id === id)
    const fixed = /** @type {Record<string, string[]>} */ ({
      system: ['System', 'Luma Intelligence guidance on features and how to use them.'],
      intelligence: [
        'Luma Intelligence',
        'Luma Intelligence uses entries you mention and standing instructions you’ve enabled for this Universe.'
      ]
    })[id] || ['Entry unavailable', 'This entry may have been removed.']
    const it = sheet({kind: 'preview', title: entry?.title || fixed[0]})
    if (!entry) {
      it.content.append(el('p', fixed[1]))
      return ready(it)
    }
    const {meta, content} = it
    if (entry.source) {
      const [kind, sourceId] = entry.source.split('/')
      // A note, a chat or a workflow opens on its own page. Nothing is started from here.
      if (routes[kind] && universeId.test(sourceId) && SHELL?.go)
        meta.append(
          button('Open source', 'link', () => {
            drop(stack[0])
            SHELL.go(routes[kind], sourceId)
          })
        )
      else meta.append(el('p', 'Source · ' + entry.source))
    }
    const machine = graph.machines.find((/** @type {any} */ row) => row.id === entry.machine)
    if (machine) meta.append(el('p', 'Machine · ' + machine.name + (machine.former ? ' · Formerly paired' : '')))
    const themes = graph.themes.filter((/** @type {any} */ row) => entry.themes.includes(row.id))
    if (themes.length) {
      const chips = el('div', '', {class: 'universe-dialog-chips'})
      chips.append(el('strong', 'Themes'), ...themes.map((/** @type {any} */ row) => el('span', row.title)))
      meta.append(chips)
    }
    if (entry.use === 'instruction')
      meta.append(el('p', entry.scope ? 'Follow for ' + entry.scope : 'Standing instruction'))
    if (entry.learning) {
      const info = el('details')
      info.append(
        el('summary', entry.learning.action + ' by Luma · ' + new Date(entry.learning.date).toLocaleDateString()),
        el('p', entry.learning.evidence)
      )
      if (entry.learning.previous && !entry.learning.edited && !reading)
        info.append(
          button(
            'Restore previous text',
            '',
            guarded(it, async () => {
              await client.change((/** @type {any} */ data) => {
                const saved = data.entries.find((/** @type {any} */ row) => row.id === id)
                if (saved?.learning?.turn !== entry.learning.turn || saved.learning.edited)
                  throw Error('The entry changed. Reopen it first.')
                saved.text = saved.learning.previous
                saved.learning.edited = true
              })
              changed()
              void draw('entry', id)
            })
          )
        )
      meta.append(info)
    }
    if (entry.text) {
      const text = el('div', '', {class: 'universe-dialog-text'})
      content.append(text)
      void notePreview(text, entry.text)
    }
    // Read in today's order: what is written first, then where it comes from and what it belongs to.
    content.append(meta)
    // What acts on the content stands with it: the related entries, each file, the copy and the duplicate.
    const beside = el('div', '', {class: 'universe-dialog-beside'})
    for (const related of graph.entries.filter((/** @type {any} */ row) => entry.related.includes(row.id)))
      beside.append(button(related.title, 'link', () => void draw('entry', related.id)))
    for (const original of [entry.original, ...(entry.files || [])].filter(Boolean)) {
      const native = !!(/** @type {any} */ (window).webkit?.messageHandlers?.lumaClipboard)
      const download = button(
        entry.files?.length ? 'Download ' + original.name : native ? 'Prepare original' : 'Download original',
        '',
        guarded(it, async () => {
          const file = await client.original(id, original.id)
          if (!stack.includes(it)) return
          const href = URL.createObjectURL(file.blob)
          const clean = file.name
            .replace(/[\\/:]/g, '_')
            .replace(/^\.+|\.+$/g, '')
            .trim()
          const name = Array.from(clean).slice(0, 56).join('') || 'Original'
          const a = el('a', native ? 'Download original' : '', {href, download: native ? name : file.name})
          if (native) {
            download.replaceWith(a)
            it.closing.push(() => URL.revokeObjectURL(href))
            a.focus()
          } else {
            a.click()
            setTimeout(() => URL.revokeObjectURL(href), 30000)
          }
        })
      )
      beside.append(download)
    }
    if (!reading) {
      if (opened.destination)
        beside.append(
          button(
            'Copy to another Universe',
            '',
            guarded(it, () => copy(entry))
          )
        )
      const modify = button('Edit', 'primary', () => entryEditor(graph, {entry}))
      addIcon(modify, 'Pencil')
      it.actions.append(
        button(
          'Delete',
          'danger',
          guarded(it, () => removeEntry(entry))
        ),
        modify
      )
    }
    if (beside.childNodes.length) content.append(beside)
    return ready(it)
  }

  // The copy names where it goes: the other graph, and the Universe in it that the person chose.
  /** @param {any} entry */
  async function copy(entry) {
    const other = opened.runtime?.local ? 'Linked workspace' : 'This computer'
    const destination = await opened.destination()
    if (!destination?.unlocked()) throw Error('Open ' + other + ' to unlock it, then try again.')
    const root = await destination.snapshot()
    const spaces = [root, ...(root.universes || [])]
    const choice = el('select')
    if (spaces.length > 1) choice.append(new Option('Choose a Universe', ''))
    spaces.forEach((space, at) => choice.append(new Option((space.name || 'My Universe') + ' · ' + other, String(at))))
    choice.value = spaces.length > 1 ? '' : '0'
    const done = await confirm({
      title: 'Copy ' + entry.title + '?',
      action: 'Copy',
      variant: 'primary',
      fill: it =>
        it.content.append(
          field('Copy to', choice),
          el('p', 'This keeps the original and adds the copy as reference material.')
        ),
      async run() {
        const space = spaces[Number(choice.value || -1)]
        if (!space) throw Error('Choose the Universe to copy to.')
        const originals = await Promise.all(
          [entry.original, ...(entry.files || [])].filter(Boolean).map(file => client.original(entry.id, file.id))
        )
        await (space === root ? destination : destination.scoped(space.id)).add(
          {
            title: entry.title,
            kind: entry.kind,
            text: entry.text,
            tags: entry.tags,
            source: 'Universe ' + (opened.identity || ''),
            related: [],
            themes: [],
            use: 'reference',
            apply: 'mention',
            scope: ''
          },
          originals.map(file => new File([file.blob], file.name, {type: file.type})),
          {unique: true}
        )
      }
    })
    if (!done) return
    if (stack[0]) drop(stack[0])
    say('Copied to ' + other + '.')
  }

  // Delete of an entry names once who else names it, and asks again where that changed before the write.
  /** @param {any} entry */
  async function removeEntry(entry) {
    /** @param {any} graph */
    const named = graph => {
      const rows = graph.entries.filter(
        (/** @type {any} */ row) =>
          row.id !== entry.id &&
          (graph.edges?.some((/** @type {any} */ edge) => edge.from === entry.id && edge.to === row.id) ||
            row.related.includes(entry.id) ||
            universeReferences(row.text).includes(entry.id))
      )
      const names = [...new Set([...rows.map((/** @type {any} */ row) => row.title), ...opened.references(entry.id)])]
      return {names, key: JSON.stringify([rows.map((/** @type {any} */ row) => row.id).sort(), names])}
    }
    let listed = ''
    const done = await confirm({
      title: 'Delete ' + entry.title + '?',
      action: 'Delete',
      async fill(it) {
        const {names, key} = named(await client.snapshot())
        listed = key
        it.content.append(
          el(
            'p',
            names.length ? 'Affected references are listed below.' : 'No references were found in the loaded workspace.'
          )
        )
        if (!names.length) return
        const rows = el('ul')
        rows.append(...names.map(name => el('li', name)))
        it.content.append(rows)
      },
      async run(again) {
        try {
          await client.change((/** @type {any} */ current) => {
            const existing = current.entries.find((/** @type {any} */ row) => row.id === entry.id)
            if (!existing) return
            if (named(current).key !== listed)
              throw Object.assign(Error('The references changed. Check the list, then delete again.'), {again: true})
            for (const file of [existing.original, ...(existing.files || [])]) if (file) current.garbage.push(file.id)
            current.edges = current.edges?.filter(
              (/** @type {any} */ edge) => edge.from !== entry.id && edge.to !== entry.id
            )
            if (current.layout) delete current.layout[entry.id]
            current.entries = current.entries.filter((/** @type {any} */ row) => row !== existing)
            for (const row of current.entries)
              row.related = row.related.filter((/** @type {string} */ id) => id !== entry.id)
          })
        } catch (/** @type {any} */ error) {
          if (error?.again) await again()
          throw error
        }
      }
    })
    if (!done) return
    gone.add(entry.id)
    deleted()
    void client.clean().catch(() => {})
  }

  // learned: a proposal of learning, which becomes an entry only by Save. machine: the one a new entry starts on.
  /** @param {any} graph @param {{entry?: any, copy?: any, learned?: any, machine?: string}} options */
  function entryEditor(graph, {entry, copy: copied, learned, machine: onMachine} = {}) {
    const heads = entry ? 'Edit ' + entry.title : learned ? 'Review lesson' : 'Add entry'
    const it = sheet({kind: 'editor', title: heads, form: true})
    it.dialog.setAttribute('data-entry', '')
    const initial = entry || learned || copied
    const title = el('input', '', {required: '', maxlength: '120', placeholder: 'Give this entry a name'})
    title.value = copied ? copied.title + ' copy' : initial?.title || ''
    const writeup = el('div', '', {class: 'universe-dialog-writeup'})
    const file = el('input', '', {type: 'file', multiple: '', 'aria-label': 'Attach a file or recording'})
    file.hidden = true
    const files = el('div', '', {class: 'universe-dialog-files'})
    const filenames = el('span')
    /** @type {any[]} */
    const selectedFiles = []
    /** @param {any[]} items */
    function addFiles(items) {
      if (items.some(item => item.size > universeOriginalLimit)) throw Error('Choose attachments up to 25 MiB each.')
      selectedFiles.push(...items)
      it.dirty = true
      filenames.replaceChildren()
      for (const item of selectedFiles) {
        const remove = button(item.name + ' ×', '', () => {
          selectedFiles.splice(selectedFiles.indexOf(item), 1)
          remove.remove()
        })
        remove.setAttribute('aria-label', 'Remove ' + item.name)
        filenames.append(remove)
      }
    }
    file.onchange = () => {
      try {
        addFiles([...file.files])
      } catch (error) {
        it.issue.textContent = oneLine(error)
      }
      file.value = ''
    }
    files.append(
      file,
      button('Attach files', '', () => file.click()),
      filenames
    )
    const machine = el('select')
    machine.append(new Option('All machines in this Universe', ''))
    for (const item of graph.machines)
      if (!item.former && (!graph.members || graph.members.includes(item.id)))
        machine.append(new Option(item.name, item.id))
    const scope = onMachine || initial?.machine || ''
    if (scope && ![...machine.options].some(option => option.value === scope))
      machine.append(new Option('Unavailable machine', scope))
    machine.value = scope
    const always = el('input', '', {type: 'checkbox'})
    always.checked = entry?.apply === 'always'
    const topics = el('div', '', {class: 'universe-dialog-topics'})
    const chosen = new Set(initial?.themes || [])
    for (const theme of graph.themes) {
      const toggle = button(theme.title, '', () => {
        if (chosen.has(theme.id)) chosen.delete(theme.id)
        else chosen.add(theme.id)
        it.dirty = true
        toggle.setAttribute('aria-pressed', String(chosen.has(theme.id)))
      })
      toggle.setAttribute('aria-pressed', String(chosen.has(theme.id)))
      topics.append(toggle)
    }
    if (!graph.themes.length) topics.append(el('small', 'No themes yet.'))
    const hint = el('div', '', {class: 'universe-dialog-hint', role: 'status'})
    const themeName = el('input')
    themeName.value = learned?.theme || ''
    const newGroup = field('New theme', themeName)
    newGroup.hidden = !learned
    const heading = el('div', '', {class: 'universe-dialog-heading'})
    heading.append(el('strong', 'Themes'))
    const suggest = button('Suggest theme', '', async () => {
      const draft = {title: title.value.trim(), text: editor.value.slice(0, 1800), space: graph.id}
      if (!draft.title && !draft.text.trim()) {
        hint.textContent = 'Add a title or write something first.'
        return
      }
      suggest.disabled = true
      hint.textContent = 'Asking Luma Intelligence…'
      try {
        const result = await opened.classify(entry?.id, draft)
        if (!result?.theme) throw Error('No suggestion available. Check the provider in Universe settings.')
        const match = graph.themes.find(
          (/** @type {any} */ row) => row.title.toLowerCase() === result.theme.toLowerCase()
        )
        const accept = button(result.theme, '', () => {
          if (match) {
            if (!chosen.has(match.id)) topics.children[graph.themes.indexOf(match)].click()
          } else {
            themeName.value = result.theme
            newGroup.hidden = false
          }
          it.dirty = true
          hint.textContent = 'Theme selected. Save to apply.'
        })
        hint.replaceChildren(el('span', match ? 'Suggested theme' : 'Create a theme'), accept)
      } catch (error) {
        hint.textContent = oneLine(error)
      } finally {
        suggest.disabled = false
      }
    })
    addIcon(suggest, 'Sparkles')
    if (opened.classify) heading.append(suggest)
    const follow = field('Use as a standing instruction', always)
    follow.className = 'universe-dialog-toggle'
    const details = el('section', '', {class: 'universe-dialog-details'})
    details.append(
      heading,
      topics,
      hint,
      newGroup,
      field('Use on', machine),
      follow,
      el('small', 'Apply this instruction to matching tasks on the selected machines, even without an @ mention.')
    )
    const removeOriginal = el('input', '', {type: 'checkbox'})
    it.content.append(field('Title', title), writeup)
    if (!learned) it.content.append(files)
    if (entry?.original) {
      const remove = field('Remove attachments', removeOriginal)
      remove.className = 'universe-dialog-toggle'
      it.content.append(remove)
    }
    it.content.append(details)
    /** @type {any} */
    const options = {
      text: initial?.text || '',
      references: opened.mentionReferences,
      recordingKey: opened.recordingKey,
      addFiles,
      attachFiles: () => file.click(),
      close: () => void leave(it),
      save: () => it.frame.requestSubmit()
    }
    const editor = noteEditor(writeup, options)
    it.closing.push(() => editor.dispose())
    editing(it, {
      async save() {
        if (editor.busy) throw Error('Finish the current recording or transfer before saving.')
        if (always.checked && !editor.value.trim()) throw Error('Write the instructions to follow.')
        const preserve = entry && always.checked === (entry.apply === 'always')
        /** @type {any} */
        const data = {
          title: universeName(title.value),
          kind: entry?.kind || (selectedFiles.length ? 'File' : 'Note'),
          text: editor.value,
          source: entry?.source || '',
          tags: initial?.tags || [],
          machine: machine.value,
          themes: [...chosen],
          related: entry?.related || [],
          use: preserve ? entry.use : always.checked ? 'instruction' : 'reference',
          apply: preserve ? entry.apply : always.checked ? 'always' : 'mention',
          scope: preserve ? entry.scope : '',
          global: preserve ? !!entry.global : always.checked
        }
        if (!data.title) throw Error('Enter a title.')
        if (themeName.value.trim()) data.newTheme = universeName(themeName.value)
        if (learned)
          return client.change((/** @type {any} */ current) => {
            if (!current.proposals.some((/** @type {any} */ row) => row.id === learned.id))
              throw Error('This proposal was already reviewed.')
            delete data.newTheme
            const name = themeName.value.trim()
            if (name) {
              let theme = current.themes.find(
                (/** @type {any} */ row) => row.title.toLowerCase() === name.toLowerCase()
              )
              if (!theme) {
                theme = {id: crypto.randomUUID(), title: universeName(name)}
                current.themes.push(theme)
              }
              if (!data.themes.includes(theme.id)) data.themes.push(theme.id)
            }
            current.entries.push({
              ...data,
              id: crypto.randomUUID(),
              design: planetDesigns[crypto.getRandomValues(new Uint32Array(1))[0] % planetDesigns.length],
              createdAt: new Date().toISOString(),
              source: learned.source || data.source
            })
            current.proposals = current.proposals.filter((/** @type {any} */ row) => row.id !== learned.id)
          })
        if (!entry) return client.add(data, selectedFiles)
        if (entry.learning) data.learning = {...entry.learning, edited: true}
        // More machines could read it: they are named and the person is asked before anything is written.
        const wide = await widened((/** @type {any} */ current) => {
          const row = current.entries.find((/** @type {any} */ item) => item.id === entry.id)
          if (!row) throw Error('This entry was removed.')
          Object.assign(row, {machine: data.machine, themes: data.themes})
        })
        const allowed =
          !wide.length ||
          (await confirm({
            title: 'Let more machines use this entry?',
            action: 'Allow',
            variant: 'primary',
            fill: saying(wideLines(graph, wide))
          }))
        if (!allowed) return false
        await client.edit(entry.id, data, selectedFiles, {removeOriginal: removeOriginal.checked})
        if (wide.length) await client.confirmWider(wide.map(row => row.id))
        if (selectedFiles[0] || removeOriginal.checked) void client.clean().catch(() => {})
      },
      remove: entry ? () => removeEntry(entry) : null,
      after: () => entry && stack.length && void draw('entry', entry.id)
    })
    return ready(it, title)
  }

  // A Delete of a theme or a line: one question that says what else changes, then one write.
  /** @param {{title: string, says: string[], graph: any, change: unknown, write: () => unknown}} options */
  async function removeWith({title, says, graph, change, write}) {
    const wide = await widened(change)
    const done = await confirm({
      title,
      action: 'Delete',
      fill: saying([...says, ...wideLines(graph, wide)]),
      async run() {
        await write()
        if (wide.length) await client.confirmWider(wide.map(row => row.id))
      }
    })
    if (done) deleted()
  }

  /** @param {any} graph @param {any} [theme] */
  function themeEditor(graph, theme) {
    const it = sheet({kind: 'editor', title: theme ? 'Edit ' + theme.title : 'Add theme', form: true})
    const title = el('input', '', {required: '', maxlength: '120'})
    title.value = theme?.title || ''
    it.content.append(field('Name', title))
    /** @param {any} data */
    const without = data => {
      data.themes = data.themes.filter((/** @type {any} */ row) => row.id !== theme.id)
      for (const entry of data.entries)
        entry.themes = entry.themes.filter((/** @type {string} */ id) => id !== theme.id)
      const key = 'theme:' + theme.id
      data.edges = data.edges?.filter((/** @type {any} */ edge) => edge.from !== key && edge.to !== key)
      if (data.layout) delete data.layout[key]
      if (data.sizes) delete data.sizes[key]
    }
    editing(it, {
      save() {
        const name = universeName(title.value)
        if (!name) throw Error('Enter a theme name.')
        return client.change((/** @type {any} */ current) => {
          const stored = theme && current.themes.find((/** @type {any} */ row) => row.id === theme.id)
          if (theme && !stored) throw Error('This theme was removed. Reload Universe.')
          if (
            current.themes.some(
              (/** @type {any} */ row) => row !== stored && row.title.toLowerCase() === name.toLowerCase()
            )
          )
            throw Error('A theme already has this name.')
          if (stored) stored.title = name
          else current.themes.push({id: crypto.randomUUID(), title: name})
        })
      },
      remove: theme
        ? () =>
            removeWith({
              title: 'Delete ' + theme.title + '?',
              says: ['Entries will stay in this Universe.'],
              graph,
              change: without,
              write: () => client.change(without)
            })
        : null
    })
    return ready(it, title)
  }

  /** @param {any} graph @param {any} edge */
  function lineEditor(graph, edge) {
    const arrow = edge.kind === 'arrow'
    const it = sheet({kind: 'editor', title: arrow ? 'Edit arrow' : 'Edit line', form: true})
    const ends = [endName(graph, edge.from), endName(graph, edge.to)]
    it.meta.append(el('p', (arrow ? 'From ' + ends.join(' to ') : 'Between ' + ends.join(' and ')) + '.'))
    const label = el('input', '', {maxlength: '80', placeholder: 'Optional label'})
    label.value = edge.label || ''
    it.content.append(
      field('Label', label),
      el(
        'small',
        arrow
          ? 'Knowledge flows from the source to the destination.'
          : 'Lines show a relationship without passing knowledge.'
      )
    )
    editing(it, {
      save: () =>
        client.change((/** @type {any} */ data) => {
          const stored = data.edges?.find((/** @type {any} */ row) => row.id === edge.id)
          if (!stored) throw Error('That line is no longer on the map.')
          stored.label = universeName(label.value, 80)
        }),
      removeWord: 'Remove connection',
      remove: () =>
        removeWith({
          title: 'Delete this ' + (arrow ? 'arrow' : 'line') + '?',
          says: [ends.join(' and ') + ' stay in this Universe.'],
          graph,
          change: {removeLine: edge.id},
          write: () => client.removeLine(edge.id)
        })
    })
    return ready(it, label)
  }

  // Mode view: a theme and a line are shown, and nothing can be changed.
  /** @param {any} graph @param {string} kind @param {any} item */
  function look(graph, kind, item) {
    const it = sheet({kind: 'preview', title: kind === 'theme' ? item.title : item.label || 'Line'})
    if (kind === 'line')
      it.meta.append(el('p', 'Between ' + endName(graph, item.from) + ' and ' + endName(graph, item.to) + '.'))
    else
      for (const entry of graph.entries.filter((/** @type {any} */ row) => row.themes.includes(item.id)))
        it.content.append(button(entry.title, 'link', () => void draw('entry', entry.id)))
    return ready(it)
  }

  /** @param {string} kind @param {string} id */
  async function draw(kind, id) {
    const mine = ++turn
    try {
      const graph = await graphNow()
      if (mine !== turn || disposed) return
      if (stack[0]) end(stack[0])
      if (kind === 'entry') return entryPreview(graph, id)
      if (kind === 'new-entry') return entryEditor(graph, {machine: id})
      if (kind === 'proposal') {
        const learned = graph.proposals.find((/** @type {any} */ row) => row.id === id)
        return learned ? entryEditor(graph, {learned}) : say('That lesson is no longer waiting.')
      }
      if (kind === 'new-theme') return themeEditor(graph)
      // Asked from the map's menu of an entry: a new entry filled from it.
      if (kind === 'duplicate') {
        const entry = graph.entries.find((/** @type {any} */ row) => row.id === id)
        return entry && !reading ? entryEditor(graph, {copy: entry}) : undefined
      }
      const item = (kind === 'theme' ? graph.themes : graph.edges || []).find((/** @type {any} */ row) => row.id === id)
      if (!item) return say('That ' + kind + ' is no longer on the map.')
      if (reading) return look(graph, kind, item)
      return kind === 'theme' ? themeEditor(graph, item) : lineEditor(graph, item)
    } catch (error) {
      say(oneLine(error))
    }
  }

  return {
    // back is what the dialog was opened from. A dialog that is drawn anew keeps the one it had.
    /** @param {'entry'|'theme'|'line'|'new-entry'|'new-theme'|'proposal'|'duplicate'} kind @param {string} id @param {any} [back] */
    open(kind, id, back) {
      if (disposed || stack.some(it => it.dirty || it.busy)) return
      if ((kind === 'entry' && gone.has(id)) || (reading && (kind.startsWith('new-') || kind === 'proposal'))) return
      if (!stack.length || (back && !stack.some(it => it.dialog.contains(back)))) origin = back || null
      void draw(kind, id)
    },
    // Asks before unsaved words are lost. false: the person stays.
    async close() {
      turn++
      if (stack.some(it => it.dirty) && !(await discard())) return false
      for (const it of stack) it.dirty = false
      if (stack[0]) drop(stack[0])
      return true
    },
    dirty: () => stack.some(it => it.dirty),
    dispose() {
      disposed = true
      turn++
      if (stack[0]) end(stack[0])
    }
  }
}
