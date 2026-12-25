// @ts-check
// Contract 5.14, part 7: the composer of one chat. Writing, sending, queueing, steering and taking back happen here.
// What a send does is the store's. The draft is kept on the device at every change, and a recovered message never
// takes the place of other text without a question. Every text of a person is written with textContent alone.
import {composerMenu} from './agent-files.js'
import {chatFiles, fileSize, uploadFile} from './chat-files.js'
import icons from './icons.js'
import {chip as referenceChip, mentioned, picker as referencePicker} from './reference-card.js'
import {chosenMode, modeLine, scoped as routeChip, styles as settingsStyles} from './provider-settings.js'
import {sizeText} from './request-card.js'
import {titled} from './universe-move.js'

const NOT_APPROVED = 'This message does not answer the question above.'
// How long the line that offers to take a send back stands.
const UNDO_SHOWN_MS = 10000
const QUEUE_FULL = 'One follow-up waits already. Edit or discard it first.'
// A small file of these kinds is stored as text, which the tools of a chat read and change. Every other file goes in
// pieces (web/chat-files.js).
const TEXTS = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(?:txt|md|csv|json)$/iu
const TEXT_MOST = 500_000

// One sentence for each reason of a held follow-up (Contract 5.13, 4, REASONS): its own, then the codes of Contract N.
// The chip of the model stands in the composer from the start.
export const styles = settingsStyles

export const REASONS = Object.freeze({
  stopped: 'You stopped the turn before this one. Send this when you are ready.',
  unknown: 'It is not known whether the turn before this one took effect. Sending this retries nothing.',
  machine_changed: 'The machine changed since this was queued. Check where it goes, then send.',
  provider_changed: 'The model changed since this was queued. Check it, then send.',
  permission_changed: 'The permission changed since this was queued. Check it, then send.',
  link_ended: 'The link this was queued from has ended. Send it from here.',
  not_stored: 'Luma could not keep this follow-up. The text is still here.',
  stale_card: 'The request this was meant for is closed or has changed. The text is kept.',
  not_connected: 'Luma does not know this connection. The owner can add it in Luma.',
  luma_not_running: 'Luma is not open on this machine. Open Luma, then call again.',
  signed_out: 'The owner is signed out of Luma. Sign in again to go on.',
  paused: 'This connection is paused. The owner can resume it in Luma.',
  ended: 'This connection has ended. The owner can add a new one.',
  restored: 'This connection came back from a backup. The owner must confirm it.',
  scope_needed: 'This connection was not given this action. The owner can change that in Luma.',
  target_not_granted: 'This connection was not given this machine or provider. The owner can change that in Luma.',
  needs_person: "Only the owner can do this, in the Luma app or the owner's portal.",
  declined: 'The owner said no to this. Do not repeat it by yourself. If they ask for it again, send it.',
  expired: 'The time for this ran out. Check what stands, and send it again if it is still wanted.',
  key_required: 'This needs a key: a UUID or at least 22 random characters. Make one and keep it for repeats.',
  key_reused: 'This key was used for something else. Make a new key.',
  key_expired: 'This key is more than 30 days old. Make a new key if it is still wanted.',
  possible_repeat:
    'The same request is still open as this request. Check it, or name it in separate_from to run a second one.',
  stale_revision: 'The item changed since it was read. Read it again, then send the change.',
  card_changed: 'What was shown has changed. Look at the new card.',
  text_not_displayable: 'The text holds characters that cannot be shown to the owner. Remove them.',
  ambiguous: 'More than one item fits. Choose one from the list.',
  invalid_input: 'The input does not fit this tool. Correct the named field.',
  coordinator_offline: 'The machine that runs Luma cannot be reached. Nothing was queued. Try later.',
  machine_offline: 'The chosen machine cannot be reached. Nothing ran on it.',
  busy: 'Luma could not take this now. Try again shortly.',
  limit_reached: 'The limit for this connection is reached. Try later.',
  budget_reached: 'What is left of the budget does not cover this.',
  unpriced_route: 'This provider has no known price, so it cannot run under a money limit.',
  model_signed_out: 'The AI that answers is signed out. Sign in to it on this computer, then ask again.',
  files_refused: 'The AI did not accept the files in this message.',
  answer_unreadable: 'Luma could not read the answer of the AI. Ask again.',
  unsupported: 'This cannot be done here.',
  update_needed: 'Luma on the other machine is too old for this. Update it.',
  inside_a_run: 'This call came from inside a Luma run. Use the tools that the run was given.',
  not_found: 'No such item is available here.',
  unknown_outcome: 'It is not known whether this took effect. It was not sent again. Check this request.'
})
const reasonOf = code => REASONS[code] ?? `This is held (${code ?? 'unknown'}).`

const OUTCOMES = {
  withdrawn: 'It was taken back before it was sent.',
  stopped: 'The turn was stopped.',
  completed: 'The turn had completed already.',
  unknown: 'It is not known whether the turn ran.'
}

let menus = 0

/** A round button that shows an icon. Its words stay its accessible name and are its title. */
export function iconed(button, name, words) {
  button.textContent = button.title = words
  button.dataset.icon = name
  const mark = button.ownerDocument.createElement('span')
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
  button.prepend(mark)
  return button
}

// The bars of the voice button, as the message box of Home draws them.
export function waved(button, words) {
  const document = button.ownerDocument
  // The words stay the button's text; the style shows the bars alone.
  button.textContent = words
  button.title = words
  button.setAttribute('aria-label', words)
  const wave = document.createElement('span')
  wave.className = 'la-wave'
  wave.setAttribute('aria-hidden', 'true')
  wave.innerHTML = '<i></i>'.repeat(5)
  button.append(wave)
  return button
}

/** @returns {any} */
const empty = () => ({text: '', references: [], files: [], machine: null, answer_only: false, local_only: false})
// The portal looks at a computer from outside, so there it goes by its own name and not by “This Mac”. The
// computer that answers is listed under an ID of its own, and the state of the shell knows it as 'mac'.
export function ownNames(shell, {machines = [], own}) {
  if (shell.surface !== 'portal') return machines
  const devices = shell.state()?.devices ?? []
  return machines.map(m => ({...m, name: devices.find(d => d.id === (m.id === own ? 'mac' : m.id))?.name ?? m.name}))
}

const filled = draft => Boolean(draft.text || draft.references.length || draft.files.length)
const same = (a, b) => a.kind === b.kind && a.id === b.id && a.sub === b.sub && a.revision === b.revision
const noteKey = reference => reference.id + ':' + (reference.revision ?? '')
const busy = turn => ['running', 'waiting', 'sending'].includes(turn.state) || turn.paused === true

/**
 * @param {any} host @param {any} options parts is for a test: the picker, the chip and the route chip. onSent is
 * called when the box has cleared for a send.
 */
export function composer(host, {store, chat, shell, frame = 'full', parts = {}, onSent = () => {}}) {
  const document = host.ownerDocument
  const {picker = referencePicker, chip = referenceChip, scoped = routeChip} = parts
  // Both load at the first press alone.
  const {drawing = () => import('./diagram.js'), viewing = () => import('./work-preview.js')} = parts
  const call = (entry, input, options) => shell.engine.call(entry, input, options)
  // What the shell alone can do for a chat. remotes(chat) holds {desktops} where this account may open one now.
  // screenStep(chat, draft) is null for a message to Luma, else a promise of whether the words are done with.
  const doors = shell.doors ?? {}

  /** @returns {any} */
  function node(tag, part, text) {
    const made = document.createElement(tag)
    if (part) made.dataset.part = part
    if (text != null) made.textContent = text
    return made
  }
  function button(act, text, press) {
    const made = node('button', null, text)
    made.type = 'button'
    made.dataset.act = act
    made.addEventListener('click', press)
    return made
  }

  let draft = empty(),
    // A message that came back while other text stood here, until the person has said where it goes.
    recovered = /** @type {any} */ (null),
    // Whether the person has changed the draft since the last send: then Cmd+Z is the browser's own.
    typed = false,
    composing = false,
    disposed = false,
    kept = /** @type {string | null} */ (null),
    saving = false,
    dirty = false,
    machines = /** @type {any[]} */ ([]),
    takes = /** @type {any} */ (null),
    pinned = '',
    // What providers.list said last, and the choice that wins for this chat: the line about the mode is made of them.
    routed = /** @type {{listed: any, pin: any} | null} */ (null),
    // The key of a send that was taken back, whose outcome the turn tells later.
    undone = /** @type {string | null} */ (null)
  // The send whose Undo line stands, its timer, and the sends whose line has had its time.
  let timed = /** @type {string | null} */ (null),
    fading = /** @type {any} */ (null)
  const faded = new Set()
  const manifests = new Map()
  // The files that are on their way up: {id, name, size, part}. One that is taken out of this list ends.
  let going = /** @type {any[]} */ ([])
  const held = chatFiles({document, call, chat, ...(parts.viewing && {viewing: parts.viewing})})

  const root = node('div', 'composer')
  root.className = 'luma-composer'
  root.dataset.frame = frame
  const status = node('p', 'composer-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  const rows = node('div', 'composer-rows'),
    chips = node('div', 'references'),
    tray = node('div', 'files'),
    field = node('textarea', 'text'),
    under = node('p', 'kept'),
    asks = node('p', 'kept'),
    tools = node('div', 'composer-tools'),
    actions = node('div', 'composer-actions'),
    choose = node('input'),
    machine = node('select', 'machine'),
    route = node('div', 'route')
  field.rows = 1
  field.setAttribute('aria-label', 'Message')
  field.placeholder = 'Ask Luma…'
  choose.type = 'file'
  choose.multiple = choose.hidden = true
  choose.tabIndex = -1
  machine.setAttribute('aria-label', 'Machine')
  // The menu's entries are drawn as those of Home's message box: an icon, then the words.
  function entry(act, icon, words, press) {
    const made = button(act, null, press)
    iconed(made, icon, words)
    made.removeAttribute('data-icon')
    return made
  }
  // Two signs of this menu are not in the icon set.
  function signed(made, drawing) {
    made.children[0].innerHTML = drawing
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${drawing}</svg>`
      : '<b></b>'
    return made
  }
  const anchor = entry('reference', 'Link2', 'Add reference', () => {
    at = -1
    references.open('')
  })
  // The look at a file of this device: its button and the section it fills. Nothing of it reaches the draft.
  const viewer = node('section', 'preview'),
    look = signed(
      entry('preview', 'Play', 'Preview file', previewFile),
      '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="m10 9 5 3-5 3Z"/>'
    )
  viewer.hidden = true
  viewer.setAttribute('aria-label', 'File preview')
  look.setAttribute('aria-expanded', 'false')
  // The AI and model of this chat stand in a dialog that this entry opens, as Chat settings does on Home.
  function openSettings() {
    shell.modal(route, {title: 'Chat settings'})
    // What was chosen there is read again when the dialog is closed.
    route.closest?.('dialog')?.addEventListener('close', () => !disposed && readRoute(), {once: true})
  }
  const settings = entry('settings', 'SlidersHorizontal', 'Chat settings', openSettings)
  const chosenName = node('small', 'chosen')
  settings.append(chosenName)
  // One flag of the draft as an entry that is ticked or not.
  function flag(act, icon, words, name) {
    const made = entry(act, icon, words, () => {
      draft[name] = !draft[name]
      changed()
    })
    return made
  }
  const answerOnly = flag('answer-only', 'MessageCircle', 'Answer only', 'answer_only'),
    localOnly = flag('local-only', 'LockKeyhole', 'Local only', 'local_only')
  const steer = entry('steer', 'ArrowUp', 'Send as steering', () => send('steer'))
  const pause = entry('pause', 'Pause', 'Pause', () => {
    const operation = pausable()
    if (operation) act(() => store.pause(operation))
  })
  const pausable = () =>
    snapshot().turns.findLast(live => live.turn.state === 'running' && !live.turn.paused && live.turn.operation)?.turn
      .operation
  // The files of this chat: their names, and the text of the one that is pressed.
  async function showFiles() {
    const panel = node('div', 'chat-files'),
      names = node('div', 'chat-files-list'),
      text = node('pre', 'chat-files-text'),
      note = node('p', 'chat-files-note', 'Loading files…')
    text.hidden = true
    panel.append(node('h2', null, 'Chat files'), note, names, text)
    shell.modal(panel)
    const listed = await Promise.resolve(shell.engine?.call('files.list', {chat})).catch(() => null)
    const items = listed?.data ?? []
    const stored = await Promise.resolve(shell.engine?.call('chats.attached', {chat})).catch(() => null)
    const others = stored?.items ?? []
    if (others.length) panel.append(held.rows(others.map(one => ({kind: 'media', id: one.id, label: one.name}))))
    note.textContent =
      items.length || others.length
        ? ''
        : listed?.problem
          ? 'Luma could not list the files.'
          : 'No files in this chat yet.'
    note.hidden = Boolean(items.length || others.length)
    names.append(
      ...items.map(item =>
        button('open-file', `${item.value.name} · ${sizeText(item.value.bytes ?? 0)}`, async () => {
          const read = await Promise.resolve(shell.engine?.call('files.read', {chat, file: item.source.id})).catch(
            () => null
          )
          text.textContent = read?.data?.[0]?.value.text ?? 'This file cannot be shown here.'
          text.hidden = false
        })
      )
    )
  }
  // The less used actions stand behind one button, so that the row stays short on a phone.
  const more = button('more', 'More', () => menu.toggle()),
    list = node('div', 'composer-menu')
  const entries = [
    steer,
    pause,
    settings,
    entry('attach', 'Paperclip', 'Attach files', () => choose.click()),
    signed(
      entry('draw', 'PanelsTopLeft', 'Draw a diagram', draw),
      '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><path d="M6.5 10v5.5a2 2 0 0 0 2 2H14"/>'
    ),
    signed(anchor, ''),
    entry('chat-files', 'File', 'Chat files', showFiles),
    look,
    answerOnly,
    localOnly
  ]
  iconed(more, 'Ellipsis', 'More')
  more.dataset.part = 'more'
  list.id = 'composer-more-' + ++menus
  list.setAttribute('role', 'menu')
  list.setAttribute('aria-label', 'More actions')
  function item(made, role = 'menuitem') {
    made.tabIndex = -1
    made.setAttribute('role', role)
  }
  for (const one of entries) item(one, one === answerOnly || one === localOnly ? 'menuitemcheckbox' : 'menuitem')
  list.append(...entries)
  more.setAttribute('aria-haspopup', 'menu')
  const menu = composerMenu(more, list, () => entries.filter(one => !one.hidden), {anchor: 'trigger'})
  // The preview gives the focus back to its button, which stands in a closed menu.
  look.focus = options => more.focus(options)
  // The chip above the box: a machine's screen.
  const remotes = node('div', 'remotes')
  remotes.setAttribute('role', 'group')
  remotes.setAttribute('aria-label', 'Chat remotes')
  const desktopChip = button('desktops', null, () => doors.remotes?.(chat).desktops?.())
  iconed(desktopChip, 'Monitor', 'Desktop')
  desktopChip.removeAttribute('data-icon')
  iconed(desktopChip.appendChild(node('span', 'onward')), 'ChevronRight', '')
  remotes.append(desktopChip)
  function offer() {
    desktopChip.hidden = remotes.hidden = !doors.remotes?.(chat)?.desktops
  }
  offer()
  // One box: the text, and beside it the machine, More, the voice button and Send.
  const picked = node('div', 'target'),
    mark = node('span', 'target-icon')
  iconed(mark, 'Laptop', '')
  const arrow = node('span', 'target-arrow')
  iconed(arrow, 'ChevronDown', '')
  picked.append(mark, machine, arrow)
  tools.append(picked, more, list, choose)
  const bar = node('div', 'composer-bar'),
    voice = node('div', 'composer-voice')
  bar.append(tools, voice, actions)
  let sendMode = '',
    machinesShown = '',
    stopping = /** @type {string | undefined} */ (undefined)
  const sendButton = button('send', 'Send', () => send('next'))
  const stop = button('stop', 'Stop task', () => act(() => store.stop(stopping)))
  iconed(stop, 'CircleX', 'Stop task')
  stop.replaceChildren(node('span', 'square'))
  stop.setAttribute('aria-label', 'Stop task')
  actions.append(sendButton, stop)
  const box = node('div', 'composer-box')
  const asksWords = node('span'),
    asksChange = button('mode', 'Change', openSettings)
  asksChange.className = 'btn quiet'
  asksChange.setAttribute('aria-label', 'Change the permission mode')
  asks.append(asksWords, ' ', asksChange)
  asks.hidden = true
  box.append(chips, tray, viewer, field, bar, under, asks)
  // "This looks like Home. Switch?": asked above the box, and only the name of the other Universe is shown.
  const elsewhere = node('div', 'universe-ask')
  elsewhere.setAttribute('role', 'status')
  elsewhere.hidden = true
  root.append(rows, remotes, status, elsewhere, box)
  host.append(root)

  // quiet: said to a screen reader alone, because the page shows what happened.
  const say = (text, quiet = false) => {
    status.textContent = text
    status.dataset.quiet = String(quiet)
  }
  const snapshot = () => store.chat(chat)
  // What the Universe of this chat holds comes first in the search.
  const universe = () => store.universe?.(chat) ?? shell.universe?.id() ?? null
  const references = picker({
    client: shell.engine,
    anchor,
    kinds: undefined,
    universe,
    onPick: reference => pick(reference)
  })
  // A typed @ opens the same picker from the text field, so that Escape gives the caret back.
  const mentions = picker({
    client: shell.engine,
    anchor: field,
    kinds: undefined,
    universe,
    onPick: reference => pick(reference)
  })
  // Where the @ that opened the picker stands, or -1.
  let at = -1
  const chosen = scoped(route, {level: 'chat', name: 'route.chat.' + chat, shell})

  // The draft is written at every change, one write at a time, and the last one stands.
  async function save() {
    dirty = true
    if (saving) return
    saving = true
    while (dirty && !disposed) {
      dirty = false
      try {
        kept = await store.draft(chat, filled(draft) ? structuredClone(draft) : null)
      } catch {
        kept = null
        say('This draft could not be kept on this device.')
      }
      paintKept()
    }
    saving = false
  }
  // A change by the person.
  function changed() {
    typed = true
    paint()
    save()
  }
  function set(next) {
    draft = {...empty(), ...structuredClone(next)}
    field.value = draft.text
    for (const reference of draft.references) if (reference.kind === 'note') manifest(reference)
    paint()
  }

  // References, and under a note what it hands over

  function add(reference) {
    if (draft.references.some(one => same(one, reference))) return say('That reference is there already.')
    draft.references = [...draft.references, reference]
    if (reference.kind === 'note') manifest(reference)
    changed()
    field.focus()
  }
  function pick(reference) {
    const held = draft.references.length
    add(reference)
    if (draft.references.length === held || field.value[at] !== '@') return
    field.value = field.value.slice(0, at) + field.value.slice(at + 1)
    field.selectionStart = field.selectionEnd = at
    at = -1
    typedIn()
  }
  function takeOut(reference) {
    // A note takes its ticks with it.
    const items = reference.kind === 'note' ? (manifests.get(noteKey(reference))?.items ?? []) : []
    const ticks = new Set(items.map(item => item.id))
    draft.references = draft.references.filter(one => one !== reference && !(one.kind === 'media' && ticks.has(one.id)))
    changed()
  }
  async function manifest(reference) {
    const key = noteKey(reference)
    if (manifests.has(key)) return
    manifests.set(key, {items: null, bytes: 0})
    try {
      const found = await call('notes.manifest', {note: reference.id, revision: reference.revision})
      manifests.set(key, found)
      if (found.items.some(item => item.sends === 'when picked')) await readRoute()
    } catch {
      manifests.delete(key)
    }
    if (!disposed) paint()
  }
  const tickOf = (reference, item) => ({
    v: 1,
    kind: 'media',
    workspace: reference.workspace,
    id: item.id,
    universe: null,
    revision: null,
    sub: null,
    label: item.name
  })
  function tick(reference, item, box) {
    const there = draft.references.find(one => one.kind === 'media' && one.id === item.id)
    if (box.checked && !there) {
      draft.references = [...draft.references, tickOf(reference, item)]
    } else if (!box.checked && there) draft.references = draft.references.filter(one => one !== there)
    changed()
  }
  function manifestRows(reference) {
    const found = manifests.get(noteKey(reference))
    if (!found?.items) return []
    const list = node('ul', 'manifest')
    for (const item of found.items) {
      const row = node('li')
      row.dataset.item = item.id
      const name = `${item.name} · ${sizeText(item.bytes)}`
      if (item.sends !== 'when picked') {
        row.textContent = `${name} · ${item.sends === 'text' ? 'Goes as text' : 'Does not go'}`
      } else {
        const label = node('label'),
          box = node('input')
        box.type = 'checkbox'
        box.checked = draft.references.some(one => one.kind === 'media' && one.id === item.id)
        box.addEventListener('change', () => tick(reference, item, box))
        label.append(box, node('span', null, `${name} · Send this file`))
        row.append(label)
        if (item.kind === 'image' && !takes?.whole && takes?.images === false)
          row.append(node('span', 'takes', 'This model takes no pictures'))
        if ((item.kind === 'recording' || item.kind === 'video') && !takes?.whole && takes?.audio === false)
          row.append(node('span', 'takes', 'Only the transcript goes to this model'))
      }
      list.append(row)
    }
    return [list]
  }

  // The machines, and what the route of this chat takes.
  async function readRoute() {
    try {
      const listed = await call('providers.list', {})
      machines = ownNames(shell, listed)
      const chosen = name => listed.choices.find(choice => choice.name === name)?.pin
      const own = chosen('route.chat.' + chat)
      const pin = own ?? chosen('route.role.reasoning-only')
      routed = {listed, pin: own ?? chosen('route.feature.luma.ask') ?? chosen('route.role.reasoning-only')}
      takes = null
      pinned = ''
      let whole = false
      if (pin) {
        const provider = machines
          .find(one => one.id === pin.machine)
          ?.providers.find(one => one.provider === pin.provider)
        const name = [provider?.label ?? pin.provider, pin.model].filter(Boolean).join(' · ')
        // The chip names the chat's own choice alone.
        if (own) pinned = name
        // A program on a computer takes every file as a file.
        whole = provider?.type === 'cli'
        const input = {machine: pin.machine, provider: pin.provider, cursor: null, query: pin.model}
        const model = pin.model ?? 'undisclosed'
        takes = (await call('providers.models', input)).items.find(item => item.model === model)?.takes ?? null
        if (takes) takes = {...takes, whole, name}
      } else takes = await anyTakes()
    } catch {
      takes = null
    }
    if (!disposed) paint()
  }

  // Luma decides: what at least one AI that the person allowed takes. null where none is allowed yet.
  async function anyTakes() {
    const allowed = machines.flatMap(machine =>
      machine.providers
        .filter(one => one.provider !== 'phone' && one.state.allowed === 'yes' && one.state.ready !== 'no')
        .map(one => ({machine: machine.id, provider: one.provider, type: one.type}))
    )
    if (!allowed.length) return null
    const lists = await Promise.all(
      allowed.map(({machine, provider}) => call('providers.models', {machine, provider, cursor: null, query: null}))
    )
    const all = lists.flatMap(list => list.items)
    const some = kind => all.some(item => item.takes[kind])
    return {
      images: some('images'),
      audio: some('audio'),
      pdf: some('pdf'),
      whole: allowed.some(one => one.type === 'cli')
    }
  }

  // Files: any one

  // Whether the bytes are words that every model reads.
  function worded(bytes) {
    try {
      return !new TextDecoder('utf-8', {fatal: true}).decode(bytes).includes('\0')
    } catch {
      return false
    }
  }
  async function attach(file) {
    const {name, size} = file
    if (!size) return say(`${name} is empty.`)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (disposed) return
    const mime = file.type || 'application/octet-stream'
    const plain = worded(bytes)
    if (plain && size <= TEXT_MOST && name.length <= 96 && TEXTS.test(name)) {
      draft.files = [...draft.files, {name, mime: file.type || 'text/plain', bytes}]
      say(`${name} is attached.`)
      return changed()
    }
    const one = {id: crypto.randomUUID(), name, size, part: 0}
    going = [...going, one]
    paint()
    try {
      const reference = await uploadFile(call, chat, {id: one.id, name, mime, bytes}, part => {
        if (disposed || !going.includes(one)) throw new Error('taken_out')
        one.part = part
        paint()
      })
      if (disposed || !going.includes(one)) return
      going = going.filter(other => other !== one)
      draft.files = [...draft.files, {id: one.id, name, mime, size, plain, reference}]
      say(`${name} is attached.`)
      changed()
    } catch {
      if (disposed || !going.includes(one)) return
      going = going.filter(other => other !== one)
      say(`${name} could not be attached.`)
      paint()
    }
  }
  function addFiles(list) {
    if (!list.length) return
    readRoute()
    for (const file of list) attach(file).catch(() => say(`${file.name} could not be read.`))
  }
  // The one sentence for a file that the chosen AI does not take, before anything of the message is sent.
  function untaken() {
    if (!takes || (takes.whole && !draft.answer_only && !draft.local_only)) return ''
    for (const file of draft.files) {
      if (!file.reference) continue
      const image = /^image\/(?:png|jpeg|gif|webp)$/.test(file.mime)
      const media = /^(?:audio|video)\//.test(file.mime)
      const taken =
        file.mime === 'application/pdf' ? takes.pdf : image ? takes.images : media ? takes.audio : file.plain
      if (taken) continue
      if (!takes.name) return 'No AI that you allowed takes this file.'
      return `${takes.name} cannot read ${file.name}.`
    }
    return ''
  }
  function chipOf(file, size, remove) {
    const made = node('div', 'file')
    made.append(
      node('span', 'file-name', file.name),
      node('small', 'file-size', fileSize(size)),
      iconed(button('remove-file', '', remove), 'X', `Remove ${file.name}`)
    )
    return made
  }

  // A drawing and a look at a file

  const leaving = new AbortController()
  let sketching = false,
    preview = /** @type {any} */ (null)
  // The block of the editor goes in at the caret, on lines of its own.
  async function draw() {
    if (sketching) return
    sketching = true
    try {
      const {editDiagram} = await drawing()
      const block = disposed ? null : await editDiagram({signal: leaving.signal})
      if (block && !disposed) {
        const at = field.selectionStart ?? field.value.length
        const before = field.value.slice(0, at),
          after = field.value.slice(field.selectionEnd ?? at)
        insert((before && !before.endsWith('\n') ? '\n' : '') + block + (after.startsWith('\n') ? '' : '\n'))
      }
    } catch {
      say('The diagram editor did not open. Try again.')
    }
    sketching = false
  }
  async function previewFile() {
    try {
      const {workPreview} = await viewing()
      if (disposed) return
      preview ??= workPreview({root: viewer, opener: look, scope: () => (disposed ? null : chat)})
      preview.toggle()
    } catch {
      say('The file preview did not open. Try again.')
    }
  }

  // Sending, queueing and steering

  const running = () => snapshot().turns.some(live => busy(live.turn))
  const cardWaits = () => snapshot().turns.some(live => live.turn.state === 'waiting' && live.turn.cards?.length)

  // A message that comes back: into an empty composer at once, else the person says where.
  function back(message, words) {
    if (filled(draft)) {
      recovered = message
      say('The composer holds other text. Choose where the recovered message goes.')
      return paint()
    }
    set(message)
    typed = false
    save()
    say(words)
    field.focus()
  }

  let stepping = false
  // A typed screen step goes to the shared screen and never into the chat.
  async function screenStep(step) {
    stepping = true
    const text = draft.text
    try {
      const done = await step
      if (!disposed && done && draft.text === text) {
        draft.text = field.value = ''
        changed()
      }
    } catch (error) {
      if (!disposed) say(error.message)
    }
    stepping = false
  }

  // A new chat whose first words clearly belong to another Universe is asked about once. Nothing switches by itself.
  const WITHIN_MS = 300
  let weighed = false,
    weighing = false
  const ready = () => !recovered && !stepping && filled(draft) && !going.length && !untaken()
  const first = () => !snapshot().head && !snapshot().turns.length

  function send(mode) {
    if (weighing) return
    // Enter again stays.
    if (!elsewhere.hidden) unask()
    const worth = !weighed && ready() && draft.text.trim() && shell.engine && first() && universe()
    if (worth && (shell.universe?.all().length ?? 0) > 1) return weigh(mode)
    return deliver(mode)
  }

  function unask() {
    elsewhere.hidden = true
    elsewhere.replaceChildren()
  }

  // No answer within 300 ms means no question.
  async function weigh(mode) {
    weighed = weighing = true
    const here = universe(),
      text = draft.text
    let timer
    const found = await Promise.race([
      Promise.resolve(call('knowledge.fits', {text: text.slice(0, 20000), universe: here})).then(
        answer => answer?.universe ?? null,
        () => null
      ),
      new Promise(done => (timer = setTimeout(done, WITHIN_MS, null)))
    ])
    clearTimeout(timer)
    weighing = false
    if (disposed) return
    const all = shell.universe.all()
    const other = all.find(one => one.id === found),
      current = all.find(one => one.id === here)
    if (!other || other === current || draft.text !== text) return deliver(mode)
    const change = button('universe-switch', 'Switch', async () => {
      unask()
      shell.universe.choose(other.id)
      // The new chat takes the Universe that is chosen when its words are written.
      await store.draft(chat, null)
      deliver(mode)
    })
    const stay = button('universe-stay', current ? 'Stay in ' + titled(current, all) : 'Stay', () => {
      unask()
      deliver(mode)
    })
    change.className = stay.className = 'btn'
    elsewhere.replaceChildren(node('span', null, 'This looks like ' + titled(other, all) + '. Switch?'), change, stay)
    elsewhere.hidden = false
  }

  async function deliver(mode) {
    if (!ready()) return
    const step = doors.screenStep?.(chat, structuredClone(draft))
    if (step) return screenStep(step)
    const queued = running()
    if (queued && snapshot().queue) return say(QUEUE_FULL)
    const message = structuredClone(draft)
    // The composer clears at once, and from here the send is the latest thing to undo.
    draft = empty()
    field.value = ''
    // The box keeps the focus of a send without its ring.
    field.dataset.quietFocus = ''
    typed = dirty = false
    kept = undone = null
    say(queued ? 'Queued. It is sent once when this turn ends.' : 'Sent.', true)
    paint()
    onSent()
    try {
      const answer = queued ? await store.queue(chat, message, mode) : await store.send(chat, message)
      if (disposed || !answer?.code) return
      say(answer.code === 'unreachable' ? 'Luma did not answer. This is sent when it does.' : reasonOf(answer.code))
      // A text that was not taken may stand as the draft again.
      if (filled(draft)) return
      const stands = await store.draft(chat)
      if (stands && !filled(draft) && !disposed) set(stands)
    } catch (error) {
      if (disposed) return
      back(message, 'That was not sent. The message is in the composer again.')
      say(`That was not sent. ${reasonOf(error.code)}`)
    }
  }

  async function takeBack() {
    const last = snapshot().undo
    if (!last || recovered) return
    let message
    try {
      message = await store.undo(chat)
    } catch (error) {
      return say(`That could not be taken back. ${reasonOf(error.code)}`)
    }
    if (disposed) return
    if (!message) return say('There is nothing to take back.')
    undone = last.key
    back(
      message,
      last.kind === 'queued'
        ? 'Taken out of the queue. The message is in the composer again.'
        : 'Taken back. The message is in the composer again.'
    )
  }

  async function act(work, words) {
    try {
      await work()
      if (!disposed && words) say(words)
    } catch (error) {
      if (!disposed) say(reasonOf(error.code))
    }
  }
  async function edit() {
    try {
      const message = await store.take(chat)
      if (disposed) return
      if (!message) return say('It was sent already.')
      back(message, 'The follow-up is in the composer again.')
    } catch (error) {
      if (!disposed) say(reasonOf(error.code))
    }
  }

  function place(how) {
    const message = recovered
    if (how === 'behind') {
      message.text = [draft.text, message.text].filter(Boolean).join('\n\n')
      message.references = [
        ...draft.references,
        ...message.references.filter(one => !draft.references.some(two => same(one, two)))
      ]
      message.files = [...draft.files, ...message.files]
      message.machine = draft.machine ?? message.machine
    }
    recovered = null
    if (how !== 'keep') {
      draft = empty()
      set(message)
      typed = true
      save()
    }
    say(
      how === 'keep'
        ? 'Your text stays. The recovered message was let go.'
        : 'The recovered message is in the composer.'
    )
    paint()
    field.focus()
  }

  // Drawing. The text field is never drawn anew: only what stands around it.

  // A chat whose program does not ask says so, in one line under the box.
  function paintAsks() {
    const pin = routed?.pin
    const at = draft.machine ?? pin?.machine
    const program = machines.find(one => one.id === at)?.providers?.find(one => one.provider === pin?.provider)
    let line = /** @type {string | null} */ (null)
    if (routed && program?.type === 'cli') {
      const of = {name: 'route.chat.' + chat, machine: at, provider: pin.provider}
      line = modeLine(program.label, pin.mode ?? chosenMode(routed.listed, of))
    }
    asksWords.textContent = line ?? ''
    asks.hidden = !line
  }

  function paintKept() {
    under.textContent = kept === 'tab' && filled(draft) ? 'Kept in this tab only' : ''
    under.hidden = !under.textContent
  }

  // Drawn again only when one of its parts is another one. A row that goes and comes back on every streamed piece moves
  // the chat above it, and takes a press on it along.
  const drawn = new Map()
  function redraw(host, parts, make) {
    const old = drawn.get(host)
    if (old?.length === parts.length && old.every((part, i) => part === parts[i])) return
    drawn.set(host, parts)
    host.replaceChildren(...make())
  }

  function queueRow(queue, waits) {
    const row = node('div', 'queue')
    row.setAttribute('role', 'group')
    row.setAttribute('aria-label', 'Queued follow-up')
    row.append(node('p', 'queue-text', queue.text))
    const buttons = []
    if (queue.state === 'sent') row.append(node('p', 'queue-reason', 'Sending…'))
    else {
      if (queue.state === 'waiting')
        row.append(node('p', 'queue-reason', 'Waits for this turn to end, then sends once.'))
      else {
        row.append(node('p', 'queue-reason', reasonOf(queue.reason)))
        buttons.push(button('queue-send', 'Send', () => act(() => store.sendQueued(chat), 'Sent.')))
      }
      buttons.push(
        button('queue-edit', 'Edit', edit),
        button('queue-discard', 'Discard', () => act(() => store.discard(chat), 'The follow-up was discarded.'))
      )
      if (waits) {
        buttons.push(
          button('queue-steer', 'Send as steering', () => act(() => store.steer(chat, queue.text), 'Sent as steering.'))
        )
        row.append(node('p', 'not-approved', NOT_APPROVED))
      }
    }
    row.append(...buttons)
    return row
  }

  function paint() {
    if (disposed) return
    const {queue, undo} = snapshot(),
      queued = running(),
      waits = cardWaits()
    const top = []
    const parts = []
    const inQueue = Boolean(queue) && undo?.kind === 'queued'
    if (undo && !inQueue && !faded.has(undo.key)) {
      if (timed !== undo.key) {
        clearTimeout(fading)
        timed = undo.key
        fading = setTimeout(() => {
          faded.add(timed)
          paint()
        }, UNDO_SHOWN_MS)
        fading.unref?.()
      }
      parts.push('undo', undo.key, undo.kind)
      top.push(() => {
        const row = node('div', 'undo')
        row.append(
          node('span', null, undo.kind === 'queued' ? 'Queued just now.' : 'Sent just now.'),
          button('undo', 'Undo', takeBack)
        )
        return row
      })
    }
    const sentence = untaken()
    if (sentence) {
      parts.push('untaken', sentence)
      top.push(() => {
        const row = node('div', 'untaken')
        row.append(
          node('span', null, sentence),
          button('other-ai', 'Choose another AI', () => shell.modal(route, {title: 'Chat settings'}))
        )
        return row
      })
    }
    if (queue) {
      parts.push('queue', queue.text, queue.state, queue.reason, waits, inQueue)
      top.push(() => {
        const row = queueRow(queue, waits)
        if (inQueue) row.append(button('undo', 'Undo', takeBack))
        return row
      })
    }
    if (recovered) {
      parts.push('question', recovered.text)
      top.push(() => {
        const ask = node('div', 'question')
        ask.setAttribute('role', 'group')
        ask.append(
          node('p', null, 'The composer holds other text. Where should the recovered message go?'),
          node('p', 'question-text', recovered.text),
          button('replace', 'Replace', () => place('replace')),
          button('behind', 'Put behind', () => place('behind')),
          button('keep', 'Keep mine', () => place('keep'))
        )
        return ask
      })
    }
    // Only a message that is being written: a queued one has the words in its own row.
    const more =
      queued && filled(draft)
        ? queue
          ? ['queue-full', QUEUE_FULL]
          : waits
            ? ['not-approved', NOT_APPROVED]
            : null
        : null
    if (more) {
      parts.push(more[0])
      top.push(() => node('p', more[0], more[1]))
    }
    redraw(rows, parts, () => top.map(make => make()))

    // A tick shows at its note. Every other reference has a chip of its own.
    const ticked = new Set()
    for (const reference of draft.references)
      if (reference.kind === 'note')
        for (const item of manifests.get(noteKey(reference))?.items ?? []) ticked.add(item.id)
    const notes = draft.references.map(reference => reference.kind === 'note' && manifests.get(noteKey(reference)))
    redraw(chips, [...draft.references, ...notes, JSON.stringify([draft.references, notes])], () => [
      ...draft.references
        .filter(reference => !(reference.kind === 'media' && ticked.has(reference.id)))
        .map(reference => {
          const box = node('div', 'reference')
          const name = reference.label ?? reference.kind
          box.append(
            chip(reference, {client: shell.engine, go: undefined}),
            iconed(
              button('remove-reference', '', () => takeOut(reference)),
              'X',
              `Remove ${name}`
            ),
            ...(reference.kind === 'note' ? manifestRows(reference) : [])
          )
          return box
        })
    ])
    redraw(tray, [...draft.files, null, ...going.flatMap(one => [one, one.part])], () => [
      ...draft.files.map(file =>
        chipOf(file, file.reference ? file.size : file.bytes.length, () => {
          draft.files = draft.files.filter(one => one !== file)
          changed()
        })
      ),
      ...going.map(one => {
        const made = chipOf(one, one.size, () => {
          going = going.filter(other => other !== one)
          paint()
        })
        const bar = node('progress', 'file-going')
        bar.max = 1
        bar.value = one.part
        bar.setAttribute('aria-label', `Uploading ${one.name}`)
        made.append(bar)
        return made
      })
    ])

    // One machine: there is nothing to decide, so its name stands there.
    // A browser and a phone run no task, so neither is a choice.
    const runners = machines.filter(m => !['web', 'ios', 'android'].includes(m.platform))
    const alone = runners.length === 1 ? runners[0] : null
    const chosen = alone && draft.machine === alone.id ? '' : (draft.machine ?? '')
    const options = alone
      ? [['', alone.name, false]]
      : [['', 'Luma decides', false], ...runners.map(m => [m.id, m.online ? m.name : `${m.name} (offline)`, !m.online])]
    if (chosen && !options.some(([id]) => id === chosen))
      options.push([chosen, machines.find(m => m.id === chosen)?.name ?? chosen, false])
    // Built again only when a choice changed: an open menu is not lost to a streamed piece.
    const offered = JSON.stringify([options, chosen])
    if (offered !== machinesShown) {
      machinesShown = offered
      machine.replaceChildren(
        ...options.map(([id, text, off]) => {
          const option = node('option', null, text)
          option.value = id
          option.disabled = off
          return option
        })
      )
    }
    machine.value = chosen

    const answered = snapshot()
      .turns.flatMap(live => live.turn.activity?.calls ?? [])
      .findLast(call => call.provider)
    const answeredBy =
      answered &&
      [
        machines.flatMap(one => one.providers ?? []).find(one => one.provider === answered.provider)?.label ??
          answered.provider,
        answered.model !== 'unknown' && answered.model
      ]
        .filter(Boolean)
        .join(' · ')
    chosenName.textContent = pinned || answeredBy || 'Use the default'
    for (const [made, on] of [
      [answerOnly, draft.answer_only],
      [localOnly, draft.local_only]
    ])
      made.setAttribute('aria-checked', String(Boolean(on)))
    offer()

    // While an answer runs: Stop in the place of Send, Queue beside it once there is text, steering under More.
    const blocked =
      Boolean(recovered) || !filled(draft) || (queued && Boolean(queue)) || going.length > 0 || Boolean(sentence)
    field.placeholder = queued ? 'Queue a follow-up…' : 'Ask Luma…'
    // Send and Stop are the same two nodes for good: a press on one is not lost to a repaint.
    const mode = queued ? 'Queue' : 'Send'
    if (sendMode !== mode) {
      sendMode = mode
      if (queued) {
        sendButton.textContent = mode
        sendButton.removeAttribute('title')
        delete sendButton.dataset.icon
      } else iconed(sendButton, 'ArrowUp', mode)
    }
    sendButton.disabled = blocked
    sendButton.hidden = queued && !filled(draft)
    stopping = queued
      ? snapshot().turns.findLast(live => busy(live.turn) && live.turn.operation)?.turn.operation
      : undefined
    stop.hidden = !stopping
    steer.hidden = !queued
    pause.hidden = !pausable()
    steer.disabled = blocked
    paintKept()
    paintAsks()
  }

  // The person

  const typedIn = () => {
    draft.text = field.value
    // What was asked was about the words as they stood.
    if (!elsewhere.hidden) unask()
    changed()
  }
  field.addEventListener('input', event => {
    typedIn()
    const found = mentioned(event, field)
    if (found < 0) return
    at = found
    mentions.open('')
  })
  // Text from outside, such as dictation, as the person's own change. insertText puts it into the text undo of the
  // browser and tells the field itself. Where a browser refuses it, the text is put in at the caret by hand.
  function insert(text) {
    if (disposed || !text) return
    field.focus()
    if (document.execCommand?.('insertText', false, text)) return
    const start = field.selectionStart ?? field.value.length,
      end = field.selectionEnd ?? start
    field.value = field.value.slice(0, start) + text + field.value.slice(end)
    field.selectionStart = field.selectionEnd = start + text.length
    typedIn()
  }
  // The name of a thing, set off from the word before it.
  function mention(name) {
    const before = field.value.slice(0, field.selectionStart ?? field.value.length)
    insert((before && !/\s$/.test(before) ? ' ' : '') + name)
  }
  field.addEventListener('blur', () => delete field.dataset.quietFocus)
  // Another AI may have been chosen meanwhile.
  field.addEventListener('focus', () => {
    if (untaken()) readRoute()
  })
  // A press into the box shows no ring, as on Home. The keyboard's way in does.
  field.addEventListener('pointerdown', () => (field.dataset.quietFocus = ''))
  field.addEventListener('compositionstart', () => {
    composing = true
  })
  field.addEventListener('compositionend', () => {
    composing = false
  })
  field.addEventListener('keydown', event => {
    const key = String(event.key).toLowerCase()
    if (key === 'z' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      // The first one after a send takes the send back. Once the person has typed it is the browser's text undo.
      if (typed || recovered || !snapshot().undo) return
      event.preventDefault()
      return takeBack()
    }
    if (key !== 'enter' || event.shiftKey || composing || event.isComposing || event.keyCode === 229) return
    // On a touch keyboard Enter is a new line, and the button sends.
    if (document.defaultView?.matchMedia?.('(pointer: coarse)').matches) return
    event.preventDefault()
    send('next')
  })
  field.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files ?? [])]
    if (!files.length) return
    event.preventDefault()
    addFiles(files)
  })
  choose.addEventListener('change', () => {
    const files = [...(choose.files ?? [])]
    choose.value = ''
    addFiles(files)
  })
  machine.addEventListener('change', () => {
    draft.machine = machine.value || null
    changed()
  })

  const off = store.on(id => {
    if (disposed || (id !== null && id !== chat)) return
    if (undone) {
      const turn = snapshot().turns.find(live => live.turn.key === undone)
      if (turn?.undone) {
        const words = OUTCOMES[turn.undone.outcome] ?? OUTCOMES.unknown
        say(`Taken back. ${words}${turn.undone.provider ? ' The provider had the message.' : ''}`)
      }
    }
    paint()
  })

  paint()
  readRoute()
  Promise.resolve(store.draft(chat)).then(
    stands => {
      if (disposed || !stands || typed || filled(draft)) return
      set(stands)
      typed = true
    },
    () => {}
  )

  return {
    addFiles,
    focus() {
      field.dataset.quietFocus = ''
      field.focus()
    },
    draft: () => structuredClone(draft),
    insert,
    mention,
    voice,
    // An entry that the page adds under More.
    adopt(made) {
      item(made)
      entries.splice(entries.indexOf(answerOnly), 0, made)
      answerOnly.before(made)
    },
    dispose() {
      if (disposed) return
      // A recovered message that still waits for its place goes behind the draft: nothing is lost.
      if (recovered) {
        const text = [draft.text, recovered.text].filter(Boolean).join('\n\n')
        const merged = {
          ...draft,
          text,
          references: [...draft.references, ...recovered.references],
          files: [...draft.files, ...recovered.files]
        }
        Promise.resolve(store.draft(chat, merged)).catch(() => {})
      }
      disposed = true
      clearTimeout(fading)
      leaving.abort()
      menu.close()
      preview?.dispose()
      held.dispose()
      off()
      references.close()
      mentions.close()
      chosen.dispose()
      root.remove()
    }
  }
}
