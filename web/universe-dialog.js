// @ts-check
// Contract 5.21, THE PAGE: one dialog to look and to edit, for an entry, a theme and a line of an OPENED graph.
// The frame, the stacking, Escape and the focus are LumaModal of web/theme.js: what is known about the item and its
// content scroll in the body, and Delete stands at the start of the footer with the primary action at its end.
import {BUILTINS, builtinTitles, builtinTotals} from './universe-builtin.js'
import {notePreview} from './note-rich.js'
import {noteEditor} from './note-editor.js'
import {planetDesigns, universeName, universeReferences} from './universe-client.js'
import {universeId} from './universe-crypto.js'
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
  const label = el('label', '', {class: 'field'})
  label.append(el('span', title), input)
  input.setAttribute('aria-label', title)
  return label
}
// A tick box stands before its words.
/** @param {string} title @param {any} box @returns {any} */
function check(title, box) {
  const label = field(title, box)
  label.className = 'check'
  label.prepend(box)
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

// The card of a node: one short sentence of what each fixed part of the map is.
/** @type {Record<string, string[]>} title and sentence */
const PARTS = {
  system: ['System', 'System: what Luma follows whenever it does something for you.'],
  intelligence: ['Luma Intelligence', 'Luma Intelligence: the AI that answers you and runs your work.'],
  workflows: ['Workflows', 'Workflows: tasks in steps that Luma runs for you.'],
  notes: ['Notes', 'Notes: everything you have written or recorded.'],
  goals: ['Goals', 'Goals: what you asked Luma to get done.'],
  schedules: ['Schedules', 'Schedules: work that Luma starts at set times.']
}
// The words of the pages of goals and schedules for a state (web/plan-page.js).
/** @type {Record<string, string>} */
const GOALS = {planned: 'Draft', stopped: 'Stopped', accepted: 'Complete', cancelled: 'Cancelled'}
/** @type {Record<string, string>} */
const RUNS = {
  running: 'In progress',
  waiting: 'Waits for you',
  done: 'Ready to review',
  failed: 'Failed',
  blocked: 'Needs help',
  stopped: 'Stopped'
}
const one = {workflows: 'workflow', notes: 'note', goals: 'goal', schedules: 'schedule'}
const ITEM = /^[A-Za-z0-9_-]{1,64}$/
/** @param {number} count @param {string} word @param {string} [many] */
const counted = (count, word, many = word + 's') => count + ' ' + (count === 1 ? word : many)
/** @param {unknown} at */
const day = at => new Date(/** @type {any} */ (at)).toLocaleDateString(undefined, {dateStyle: 'medium'})
/** @param {unknown} at */
const time = at =>
  new Date(/** @type {any} */ (at)).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})
/** @param {any} row a goal as workflows.goals tells it */
const goalState = row => {
  if (row.hold) return 'On hold'
  const status = row.body?.status
  if (status === 'active') return RUNS[row.state?.attempts?.at(-1)?.state] ?? 'In progress'
  return GOALS[status] ?? ''
}
/** @param {any} row a schedule as workflows.schedules tells it */
const scheduleSays = row => {
  if (row.hold) return 'A schedule on hold. It does not run until you have looked at it.'
  if (row.next) return 'A schedule. It runs next on ' + time(row.next) + '.'
  if (row.body?.status === 'paused') return 'A schedule that is paused.'
  return 'A schedule with no run ahead.'
}
// A card stands beside what was pressed. On a narrow screen it is the sheet at the bottom that every dialog is.
/** @param {any} dialog @param {any} from */
function beside(dialog, from) {
  const view = /** @type {any} */ (window)
  if (view.matchMedia?.('(max-width: 560px)').matches || !from?.getBoundingClientRect) return
  const a = from.getBoundingClientRect(),
    d = dialog.getBoundingClientRect()
  let left = a.right + 12
  if (left + d.width > view.innerWidth - 8) left = a.left - d.width - 12
  if (left < 8) left = Math.max(8, Math.min(view.innerWidth - d.width - 8, a.left + a.width / 2 - d.width / 2))
  const top = Math.max(8, Math.min(a.top, view.innerHeight - d.height - 8))
  Object.assign(dialog.style, {position: 'fixed', inset: 'auto', margin: '0', left: left + 'px', top: top + 'px'})
}

/**
 * @param {{SHELL: any, opened: any, universe: string|null, mode: 'view'|'edit', say: (text: string) => void, changed: () => void, builtin?: any, closed?: () => void}} ports
 */
export function createUniverseDialogs({SHELL, opened, universe, mode, say, changed, builtin, closed}) {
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

  const Modal = () => /** @type {any} */ (window).LumaModal
  // One dialog: preview or editor. It is filled by its caller and then shown by ready.
  /** @param {{kind: string, title: string, form?: boolean, size?: string, icon?: any, subtitle?: any, gone?: () => void}} options @returns {any} */
  function sheet({kind, title, form = false, size, icon, subtitle, gone: left}) {
    /** @type {any} */
    const it = {kind, dirty: false, closing: [], quiet: false}
    const modal = Modal().open({
      title,
      form,
      size,
      icon,
      subtitle,
      from: stack.length ? document.activeElement : origin,
      leave: async () => !it.dirty || (await discard()),
      closed: () => {
        stack.splice(stack.indexOf(it), 1)
        for (const run of it.closing) run()
        if (it.quiet || stack.length) return
        left?.()
        origin = null
        closed?.()
      }
    })
    modal.dialog.classList.add('universe-dialog')
    modal.dialog.setAttribute('data-kind', kind)
    const meta = el('div', '', {class: 'universe-dialog-meta'})
    modal.body.append(meta)
    const {dialog, heading, body, footer: actions, issue, form: frame} = modal
    Object.assign(it, {modal, dialog, heading, meta, content: body, issue, actions, frame})
    stack.push(it)
    return it
  }
  /** @param {any} it @param {any} [target] */
  function ready(it, target) {
    ;(target || it.heading).focus()
    return it
  }
  // Takes a dialog and all that lie over it away, and the page is not told.
  /** @param {any} it */
  function end(it) {
    for (const one of stack.slice(stack.indexOf(it))) one.quiet = true
    it.modal.close()
  }
  // ... and by the person: the page is told once the last one is gone.
  /** @param {any} it */
  const drop = it => it.modal.close()
  /** @param {any} it @param {() => unknown} run */
  const guarded = (it, run) => it.modal.act(run)
  // A question over the dialog it came from. run may throw: the question stays. again() of run fills it anew.
  /**
   * @param {{title: string, action: string, variant?: string, fill: (it: any) => unknown, run?: (again: () => unknown) => unknown}} options
   * @returns {Promise<boolean>}
   */
  function confirm({title, action, variant = 'danger', fill, run}) {
    /** @type {any} */
    let box
    const draw = async () => {
      box.body.replaceChildren()
      await fill({content: box.body})
    }
    return Modal().confirm({
      title,
      action,
      danger: variant === 'danger',
      fill: (/** @type {any} */ modal) => {
        box = modal
        box.dialog.classList.add('universe-dialog')
        box.dialog.setAttribute('data-kind', 'confirm')
        return draw()
      },
      run: () => run?.(draw)
    })
  }
  /** @param {string[]} lines */
  const saying = lines => (/** @type {any} */ it) => it.content.append(...lines.map(line => el('p', line)))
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
    it.actions.append(button('Cancel', '', () => void it.modal.leave()))
    if (remove) it.actions.append(button(removeWord, 'danger', guarded(it, remove)))
    it.actions.append(el('button', 'Save', {type: 'submit', class: 'luma-modal-action primary'}))
  }
  // After a Delete: everything closes and the page draws anew.
  function deleted() {
    for (const it of stack) it.dirty = false
    if (stack[0]) drop(stack[0])
    changed()
  }

  /** @param {any} graph @param {string} id */
  function entryPreview(graph, id, others = []) {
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
      if (id === 'system') {
        const counts = el('p')
        it.content.append(counts)
        const entries = graph.entries.length + (graph.entries.length === 1 ? ' entry' : ' entries')
        void builtinTotals(SHELL).then(found => {
          counts.textContent = 'In Luma now: ' + [...found, entries].join(' · ')
        })
      }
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
    // What the map draws as lines, in words.
    const linked = el('div', '', {class: 'universe-dialog-linked'})
    beside.append(linked)
    void Promise.resolve(SHELL?.engine?.call('knowledge.lines', {ids: [entry.id]}))
      .then(found => {
        const lines = found?.items[0]?.lines ?? []
        if (!lines.length) return
        const list = el('ul')
        for (const line of lines) list.append(el('li', line.title + (line.sure ? '' : ' · likely')))
        linked.append(el('h3', 'Linked to'), list)
      })
      .catch(() => {})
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
      if (opened.destination || others.length)
        beside.append(
          button(
            'Copy to another Universe',
            '',
            guarded(it, () => copy(entry, others))
          )
        )
      if (others.length)
        beside.append(
          button(
            'Move to another Universe',
            '',
            guarded(it, () => move(entry, others))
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

  /** @param {{name: string, first: boolean}} space */
  const spaceName = space => space.name || (space.first ? 'Personal' : 'My Universe')

  // The copy names where it goes: another Universe of this graph, or one of the other graph.
  /** @param {any} entry @param {any[]} others the other Universes of this graph */
  async function copy(entry, others) {
    const other = opened.runtime?.local ? 'Linked workspace' : 'This computer'
    const destination = opened.destination ? await opened.destination() : null
    const open = !!destination?.unlocked()
    // Without the other graph the Universes of this one are still offered.
    if (opened.destination && !open && !others.length) throw Error('Open ' + other + ' to unlock it, then try again.')
    const root = open ? await destination.snapshot() : null
    const places = [
      ...others.map(space => ({label: spaceName(space), where: '', to: () => opened.client.scoped(space.id)})),
      ...(root ? [root, ...(root.universes || [])] : []).map((space, at) => ({
        // The first of this computer has a name of its own here too, where the other graph is the local one.
        label: (space.name || (!at && !opened.runtime?.local ? 'Personal' : 'My Universe')) + ' · ' + other,
        where: other,
        to: () => (at ? destination.scoped(space.id) : destination)
      }))
    ]
    const choice = el('select')
    if (places.length > 1) choice.append(new Option('Choose a Universe', ''))
    places.forEach((place, at) => choice.append(new Option(place.label, String(at))))
    choice.value = places.length > 1 ? '' : '0'
    let went = ''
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
        const place = places[Number(choice.value || -1)]
        if (!place) throw Error('Choose the Universe to copy to.')
        const originals = await Promise.all(
          [entry.original, ...(entry.files || [])].filter(Boolean).map(file => client.original(entry.id, file.id))
        )
        // The copy is held to the computers that could read the entry.
        const readers = await client.readers(entry.id)
        await place.to().add(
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
            scope: '',
            ...(readers !== 'none' && {kept: readers})
          },
          originals.map(file => new File([file.blob], file.name, {type: file.type})),
          {unique: true}
        )
        went = place.where || place.label
      }
    })
    if (!done) return
    if (stack[0]) drop(stack[0])
    say('Copied to ' + went + '.')
  }

  // A move inside one graph: the same entry, under another Universe.
  /** @param {any} entry @param {any[]} others */
  async function move(entry, others) {
    const choice = el('select')
    if (others.length > 1) choice.append(new Option('Choose a Universe', ''))
    others.forEach(space => choice.append(new Option(spaceName(space), space.id)))
    choice.value = others.length > 1 ? '' : others[0].id
    let went = ''
    const done = await confirm({
      title: 'Move ' + entry.title + '?',
      action: 'Move',
      variant: 'primary',
      fill: it =>
        it.content.append(
          field('Move to', choice),
          el('p', 'Its themes and lines stay behind. It reaches no computer that it was kept from.')
        ),
      async run() {
        const space = others.find(one => one.id === choice.value)
        if (!space) throw Error('Choose a Universe.')
        await client.moveEntry(entry.id, space.id)
        went = spaceName(space)
      }
    })
    if (!done) return
    deleted()
    say('Moved to ' + went + '.')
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
    const it = sheet({kind: 'editor', title: heads, form: true, size: 'large'})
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
    const only = el('input', '', {type: 'checkbox'})
    // A lesson whose source is gone stays out when a person saves it.
    only.checked =
      entry?.apply === 'asked' || (entry?.apply === 'mention' && !!entry.learning && !entry.learning.edited)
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
    const everywhere = el('input', '', {type: 'checkbox'})
    everywhere.checked = initial?.everywhere === true
    const follow = check('Use as a standing instruction', always)
    const named = check('Only when I mention it', only)
    const details = el('section', '', {class: 'universe-dialog-details'})
    details.append(
      heading,
      topics,
      hint,
      newGroup,
      field('Use on', machine),
      check('Use everywhere', everywhere),
      el('small', 'Luma can use it in your other Universes too.'),
      follow,
      named,
      el('small', 'Apply this instruction to matching tasks on the selected machines, even without an @ mention.')
    )
    const removeOriginal = el('input', '', {type: 'checkbox'})
    it.content.append(field('Title', title), writeup)
    if (!learned) it.content.append(files)
    if (entry?.original) {
      const remove = check('Remove attachments', removeOriginal)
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
      close: () => void it.modal.leave(),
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
          apply: always.checked
            ? preserve
              ? entry.apply
              : 'always'
            : only.checked
              ? 'asked'
              : preserve && entry.apply !== 'asked'
                ? entry.apply
                : 'mention',
          scope: preserve ? entry.scope : '',
          global: preserve ? !!entry.global : always.checked,
          // Stored only where on. An entry that had it keeps no such field once it is off.
          everywhere: everywhere.checked || undefined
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
        if (!entry) {
          const readers = copied ? await client.readers(copied.id) : 'none'
          return client.add(readers === 'none' ? data : {...data, kept: readers}, selectedFiles)
        }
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

  // What the card of one node says: its title, its sentence, its state, where it has an address its link, and what
  // else can be done with it.
  /** @param {any} graph @param {string} point a part of the map, 'star:notes:ID', 'theme:ID', 'machine:ID' or an entry */
  function told(graph, point) {
    const [first, second, third] = point.split(':')
    if (first === 'star') {
      const row = builtin?.node(second).items.find((/** @type {any} */ item) => item.id === third)
      if (!row) return null
      const word = one[/** @type {keyof typeof one} */ (second)]
      const card = {
        title: row.title || 'Untitled',
        link: {page: second, id: third, word: 'Open this ' + word},
        sentence: 'A ' + word + ' of yours.',
        state: ''
      }
      if (second === 'notes') card.state = row.updatedAt ? 'Changed ' + day(row.updatedAt) : ''
      if (second === 'goals')
        Object.assign(card, {sentence: 'A goal that Luma works on for you.', state: goalState(row)})
      if (second === 'schedules') card.sentence = scheduleSays(row)
      if (second === 'workflows')
        Object.assign(card, {
          sentence: 'A workflow that Luma runs for you.',
          state: Number.isSafeInteger(row.steps) ? counted(row.steps, 'step') : '',
          // What it does, in its own words.
          later: async () => {
            const found = await SHELL?.engine?.call('workflows.read', {automation: third})
            const words = String(found?.row?.body?.prompt ?? '')
              .trim()
              .split('\n')[0]
            return words.length > 180 ? words.slice(0, 180).trimEnd() + '…' : words
          }
        })
      return card
    }
    if (PARTS[point]) {
      const [title, sentence] = PARTS[point]
      const card = {title, sentence, state: '', link: null, actions: /** @type {any[]} */ ([])}
      if (point === 'system') card.state = counted(graph.entries.length, 'entry', 'entries')
      if (!BUILTINS.includes(point)) return card
      const node = builtin?.node(point)
      const word = one[/** @type {keyof typeof one} */ (point)]
      card.state = !node ? '' : node.failed ? 'Not reachable' : node.loaded ? counted(node.total, word) : 'Loading'
      if (node?.failed) card.actions.push(['Try again', () => builtin.press('retry:' + point)])
      return {...card, link: {page: point, id: '', word: 'Open ' + builtinTitles[point].toLowerCase()}}
    }
    if (first === 'theme') {
      const theme = graph.themes.find((/** @type {any} */ row) => row.id === second)
      if (!theme) return null
      const members = graph.entries.filter((/** @type {any} */ row) => row.themes.includes(second)).length
      return {
        title: theme.title,
        sentence: 'A theme: it groups entries that belong together.',
        state: counted(members, 'entry', 'entries'),
        actions: [[reading ? 'Details' : 'Edit theme', () => void draw('theme', second)]]
      }
    }
    if (first === 'machine') {
      const tied = graph.entries.filter((/** @type {any} */ row) => row.machine === second).length
      const joined =
        tied > 0 || graph.edges?.some((/** @type {any} */ edge) => edge.from === point || edge.to === point)
      const usable =
        graph.machines.some((/** @type {any} */ row) => row.id === second && !row.former) &&
        (!graph.members || graph.members.includes(second))
      const actions = /** @type {any[]} */ ([])
      if (!reading && usable) actions.push(['Add an entry for this computer', () => void draw('new-entry', second)])
      if (!reading && !joined && graph.layout?.[point]) actions.push(['Take off the map', () => void takeOff(point)])
      return {
        actions,
        title: machineName(graph, second),
        sentence: 'One of your computers. The entries tied to it are used there.',
        state: counted(tied, 'entry', 'entries')
      }
    }
    const entry = graph.entries.find((/** @type {any} */ row) => row.id === point)
    if (!entry || gone.has(point)) return null
    const themes = graph.themes.filter((/** @type {any} */ row) => entry.themes.includes(row.id))
    return {
      title: entry.title,
      sentence: 'An entry of your Universe: ' + entry.kind + '.',
      state: themes.length ? 'In ' + list(themes.map((/** @type {any} */ row) => row.title)) : '',
      link: {page: 'universes', id: point, word: 'Open this entry'},
      actions: [['Details', () => void draw('entry', point)]]
    }
  }

  // A computer that nothing is joined to leaves the map. It stays one of the person's computers.
  /** @param {string} point */
  async function takeOff(point) {
    try {
      await client.change((/** @type {any} */ data) => {
        if (data.layout) delete data.layout[point]
      })
      deleted()
    } catch (error) {
      say(oneLine(error))
    }
  }

  // The address of a page is a real link. A browser opens it in a new tab. An app without tabs opens it in place.
  /** @param {any} it @param {{page: string, id: string, word: string}} link */
  function linkTo(it, {page, id, word}) {
    const portal = SHELL?.surface === 'portal'
    const href = (portal ? '/workspace/' : '/') + page + (id ? '/' + id : '')
    const a = el('a', word, {href, class: 'luma-modal-action primary'})
    if (portal || SHELL?.openTab) {
      a.setAttribute('target', '_blank')
      a.setAttribute('rel', 'noopener')
    }
    // The portal's browser does the rest by itself.
    if (portal) return a
    const follow = (/** @type {any} */ event) => {
      event.preventDefault()
      // A tab of the hub's own page needs a code of its own.
      if (SHELL?.openTab) {
        SHELL.openTab(href)
        return drop(it)
      }
      // An entry's page is its dialog over this map.
      if (page === 'universes') return void draw('entry', id)
      drop(it)
      SHELL?.go?.(page, id && (page === 'goals' || page === 'schedules') ? {open: id} : id || undefined, true)
    }
    a.onclick = follow
    a.onauxclick = (/** @type {any} */ event) => {
      if (event.button === 1) follow(event)
    }
    return a
  }

  /** @param {any} graph @param {string} point */
  function about(graph, point) {
    const card = /** @type {any} */ (told(graph, point))
    if (!card) return say('That is no longer on the map.')
    const from = origin
    // The glyph of what was pressed, in its own colour.
    const art = (
      from?.querySelector?.('.universe-glyph, .universe-builtin-icon') ??
      from?.closest?.('[data-point]')?.querySelector?.('.universe-builtin-icon')
    )?.cloneNode?.(true)
    const icon = art && el('span', '', {class: 'universe-node universe-about-icon'})
    if (art) {
      if (from?.dataset?.design) icon.setAttribute('data-design', from.dataset.design)
      icon.append(art)
    }
    const state = el('span', card.state)
    const act = from?.dataset?.act,
      spot = from?.dataset?.point
    const it = sheet({
      kind: 'about',
      title: card.title,
      size: 'small',
      icon: icon || undefined,
      subtitle: state,
      // A map that was drawn anew under the card has another element for the same node.
      gone: () => {
        if (from?.isConnected !== false) return
        const found = act ? '[data-act="' + act + '"]' : spot ? '[data-point="' + spot + '"]' : ''
        if (found) /** @type {any} */ (document.querySelector(found))?.focus()
      }
    })
    it.dialog.classList.add('universe-about', 'cs-node-sheet')
    const sentence = el('p', card.sentence)
    it.content.append(sentence)
    for (const [label, run] of card.actions ?? []) it.actions.append(button(label, '', () => run()))
    if (card.link && (!card.link.id || ITEM.test(card.link.id))) it.actions.append(linkTo(it, card.link))
    const settle = () => {
      if (stack.includes(it)) beside(it.dialog, from)
    }
    ready(it)
    settle()
    void card
      .later?.()
      .then((/** @type {string} */ words) => {
        if (words) sentence.textContent = words
        settle()
      })
      .catch(() => {})
    if (point === 'system')
      void builtinTotals(SHELL).then(found => {
        state.textContent = [...found, card.state].join(' · ')
        settle()
      })
    return it
  }

  /** @param {string} kind @param {string} id */
  async function draw(kind, id) {
    const mine = ++turn
    try {
      const graph = await graphNow()
      if (mine !== turn || disposed) return
      if (stack[0]) end(stack[0])
      if (kind === 'about') return about(graph, id)
      if (kind === 'entry') {
        const all = reading ? [] : ((await opened.client.universes?.()) ?? [])
        if (mine !== turn || disposed) return
        // The one that is open is the one that holds this graph: the first has no ID in it.
        const here = universe && all.some(space => space.id === universe) ? universe : all[0]?.id
        return entryPreview(
          graph,
          id,
          all.filter(space => space.id !== here)
        )
      }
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
    /** @param {'about'|'entry'|'theme'|'line'|'new-entry'|'new-theme'|'proposal'|'duplicate'} kind @param {string} id @param {any} [back] */
    open(kind, id, back) {
      if (disposed || stack.some(it => it.dirty || it.modal.busy)) return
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
