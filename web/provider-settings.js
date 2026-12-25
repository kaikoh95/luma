// @ts-check
// Settings, Luma intelligence: the only editor of provider choices (Contract 5.10, THE PAGE). The same file runs in
// the app and in the portal. Every text from a provider or a person is written with textContent alone.
import {aiChoice} from './ai-choice.js'
import {styles as listStyles} from './list-window.js'
import {loadingRows, sheets, veil} from './loading-shell.js'
import {linkStyle} from './request-card.js'
import {searchField} from './search-field.js'

const PLANNER = 'route.role.reasoning-only',
  AGENTS = 'route.role.machine-run'
const SKILLS =
  "This decides what Luma's own reasoning may name. A run on a machine uses everything the program has there."
const CHANGED = 'This connection has changed. Agree again.'
const SCAN_WAITS = [2000, 8000]
const PLATFORMS = {macos: 'macOS', windows: 'Windows', linux: 'Linux'}

// The labels of today (hub/cli-preferences.js:34-50), by provider and mode ID.
const AUTOMATIC_NAME = 'Automatic, asks rarely',
  FULL_NAME = 'Full access',
  OWN_SETTING = 'Program’s own setting'
const MODES = {
  codex: {
    automatic: AUTOMATIC_NAME,
    'danger-full-access': FULL_NAME,
    'read-only': 'Read only',
    'workspace-write': 'Workspace write'
  },
  claude: {
    auto: AUTOMATIC_NAME,
    bypassPermissions: FULL_NAME,
    manual: 'Ask each time',
    dontAsk: 'Refuse what is not allowed yet',
    plan: 'Plan only',
    acceptEdits: 'Accept edits'
  },
  'gemini-cli': {yolo: FULL_NAME, auto_edit: 'Automatic edits', plan: 'Plan only', default: 'Standard review'}
}
const AUTOMATIC = ['auto', 'automatic'],
  FULL = ['bypassPermissions', 'danger-full-access', 'yolo']
// Automatic first, then full access, then the rest as the program names them.
const rank = id => (AUTOMATIC.includes(id) ? 0 : FULL.includes(id) ? 1 : 2)
// What full access means, and what Luma no longer asks in it (the 'full' lines of LUMA_CARDS in hub/engine-levels.js).
const fullWords = (program, computer) =>
  `On ${computer}, ${program} runs any command as you, changes and deletes any file and does not ask, also where that sends or pays. Schedules that use this choice do the same with nobody watching.`
// A full access from before the button: what it does until the person presses it.
const PIN_WAITS = 'Not confirmed yet: the program has full access, and Luma still asks its own questions.',
  DEFAULT_WAITS = 'Not confirmed yet: this is not used until you confirm it.'
const FULL_REACH =
  'Luma stops asking too, also before a Shortcut or a new terminal session. A Shortcut can send messages or pay.'

/**
 * The mode that a run takes where its own choice names none, or null for the program's own setting. As ownChoice in
 * hub/engine-levels.js, over what providers.list says: only this computer's pins, only the role of this purpose, and
 * a default in full only where the person confirmed it.
 * @param {any} listed
 * @param {{name?: string | null, machine: string, provider: string, feature?: string | null, purpose?: string}} of
 */
export function chosenMode(listed, {name = null, machine, provider, feature = 'chat', purpose = 'reasoning-only'}) {
  const action = listed.features?.find(one => one.feature === feature)?.action
  const names = [name, action && 'route.feature.' + action, 'route.role.' + purpose]
  if (purpose === 'machine-run') names.push('route.machine.' + machine)
  const pin = names
    .map(one => listed.choices.find(choice => choice.name === one)?.pin)
    .find(one => one?.machine === machine && one.provider === provider && one.mode)
  if (pin) return pin.mode
  const program = listed.machines
    .find(one => one.id === machine)
    ?.providers.find(one => one.provider === provider)?.program
  const mode = program?.modes?.[feature ?? 'default'] ?? program?.modes?.default ?? null
  return FULL.includes(mode) && !program.confirmed ? null : mode
}

// A choice with a mode, and the mark that the person pressed for full access where that is the mode.
const withMode = (pin, mode) => {
  const {confirmed: _, ...rest} = pin
  return {...rest, mode, ...(FULL.includes(mode) && {confirmed: true})}
}
// A program's defaults with new modes. The mark stays only while one of them is full, and a press sets it.
const withModes = (program, modes, pressed) => {
  const {confirmed, ...rest} = program
  const full = Object.values(modes).some(mode => FULL.includes(mode))
  return {...rest, modes, ...(full && (pressed || confirmed) && {confirmed: true})}
}

/** The quiet line of a chat whose program does not ask, or null where it asks as usual. */
export function modeLine(program, mode) {
  if (FULL.includes(mode)) return `${program} has full access in this chat.`
  return AUTOMATIC.includes(mode) ? `${program} runs on automatic in this chat.` : null
}
const WORDS = {
  consent_needed: 'Agree to this connection first.',
  stale_revision: CHANGED,
  not_offered: 'That choice is not offered there.',
  invalid_input: 'Something in that choice is not allowed.',
  not_owner: 'Only the owner can change this.',
  unreachable: 'Luma did not answer. Check the connection and try again.'
}
const wordsFor = code => WORDS[code] ?? `That did not save (${code ?? 'unknown'}).`

/** @param {{clock?: {now(): number, sleep(ms: number): Promise<any>}, keyForm?: (() => Promise<any>) | null}} [given]
 * keyForm gives today's form for keys and addresses, the one place that takes a key. The app hands it in. */
export async function load({clock, keyForm = null} = {}) {
  const ports = {
    clock: clock ?? {now: Date.now, sleep: ms => new Promise(done => setTimeout(done, ms))},
    keyForm
  }
  return {mount: (host, shell) => mount(host, shell, ports), styles}
}

// The page's own sheet, and that of the search field of its pickers.
export const styles = ['/provider-settings.css', ...listStyles]

const started = tool => [tool.file, ...tool.args].join(' ')

// What the page and the small picker share: the list, the pickers, the one status line and the yes.
// local is a choice that is kept by the caller and not as a setting.
/** @param {{name: string, machine: string, pin: any} | null} [local] */
function editor(document, shell, {clock}, draw, local = null) {
  void sheets(document, styles)
  const root = document.createElement('div')
  root.className = 'luma-settings'
  const status = node('p', 'ls-status')
  status.setAttribute('role', 'status')
  // The line stays where it is, so that a reader is told of it. The rest is drawn again.
  const body = node('div')
  root.append(status, body)

  /** @type {any} */
  let data = null
  /** @type {string | null} */
  let failed = null
  /** @type {any} */
  let asking = null
  // A full access that was picked and not yet pressed: nothing is written before the button.
  /** @type {any} */
  let widening = null
  let disposed = false,
    queue = /** @type {Promise<any>} */ (Promise.resolve()),
    reads = 0,
    built = new Map()
  /** @type {string | null} */
  let wanted = null
  // One page of models for each picker and provider, and one search field for each picker.
  const pages = new Map(),
    fields = new Map()

  function node(name, className, text) {
    const made = document.createElement(name)
    if (className) made.className = className
    if (text != null) made.textContent = text
    return made
  }
  function keyed(made, key) {
    made.dataset.key = key
    built.set(key, made)
    return made
  }
  function button(key, text, press, kind = '') {
    const made = keyed(node('button', ('btn ' + kind).trim(), text), key)
    made.type = 'button'
    made.addEventListener('click', press)
    return made
  }
  /** @param {any[][]} options each [value, text, disabled] */
  function select(key, label, options, value, change) {
    const wrap = node('label', 'field')
    const made = keyed(node('select'), key)
    for (const [id, text, off] of options) {
      const option = node('option', '', text)
      option.value = id
      option.disabled = !!off
      made.append(option)
    }
    made.value = value
    made.addEventListener('change', () => change(made.value))
    wrap.append(node('span', '', label), made)
    return wrap
  }
  function checkbox(key, label, checked, change) {
    const wrap = node('label', 'check')
    const made = keyed(node('input'), key)
    made.type = 'checkbox'
    made.checked = checked
    made.addEventListener('change', () => change(made.checked))
    wrap.append(made, node('span', '', label))
    return wrap
  }

  const say = text => {
    status.textContent = text
  }
  const call = (entry, input) => {
    const client = shell.engine
    return client ? client.call(entry, input) : Promise.reject(Object.assign(Error('closed'), {code: 'closed'}))
  }
  const machineOf = id => data.machines.find(m => m.id === id)
  const providerOf = (machine, name) => machineOf(machine)?.providers.find(p => p.provider === name)
  const choiceOf = name =>
    local && name === local.name ? {name, pin: local.pin} : data.choices.find(c => c.name === name)
  // A choice of the caller's is offered the providers of its own machine alone.
  const machines = () => {
    if (!local) return data.machines
    const at = machineOf(local.machine) ?? (local.machine === 'mac' ? machineOf(data.own) : null)
    return at ? [at] : []
  }
  const external = p => p?.type === 'api' || p?.type === 'cli'
  const changed = p => !!data.on && p.consent === 'changed'

  function render() {
    if (disposed) return
    const active = document.activeElement,
      held = active && root.contains(active) ? active.dataset?.key : null
    built = new Map()
    const out = []
    if (data) out.push(...draw())
    else if (failed) out.push(node('p', '', failed), button('retry', 'Try again', refresh))
    else out.push(loadingRows(document, 'Loading Luma intelligence'))
    body.replaceChildren(...out)
    const to = wanted ?? held
    if (to) (built.get(to) ?? built.get(to.replace(/:[^:]*$/, ':provider')))?.focus()
    if (built.has(wanted)) wanted = null
  }

  async function refresh() {
    const mine = ++reads
    try {
      const next = await call('providers.list', {})
      if (disposed || mine !== reads) return
      data = next
      failed = null
    } catch (error) {
      if (disposed || mine !== reads) return
      failed = error.code === 'not_owner' ? WORDS.not_owner : 'These settings did not load.'
    }
    render()
  }

  // Choices go one at a time, in the order they were made. A refused one is drawn back to what stands.
  function choose(name, value) {
    const done = queue.then(async () => {
      if (local && name === local.name) {
        local.pin = value
        render()
        return true
      }
      try {
        await call('providers.choose', {name, value})
        say('Saved.')
        await refresh()
        return true
      } catch (error) {
        say(wordsFor(error.code))
        await refresh()
        render()
        return false
      }
    })
    queue = done
    return done
  }

  const runs = pin => !!pin && providerOf(pin.machine, pin.provider)?.holds.includes('machine-run') === true
  const samePin = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

  // What the one list of AIs writes: the AI that answers, and the AI of tasks. An AI with no tools of its own leaves
  // tasks to Luma. A change within the same AI leaves a second AI that was set for tasks as it is.
  function both(pin) {
    const was = choiceOf(PLANNER)?.pin ?? null,
      tasks = choiceOf(AGENTS)?.pin ?? null
    const same = !!pin && !!was && pin.machine === was.machine && pin.provider === was.provider
    const follows = !same || !tasks || samePin(tasks, was)
    return [[PLANNER, pin], ...(follows ? [[AGENTS, runs(pin) ? pin : null]] : [])]
  }
  async function write(writes) {
    for (const [name, pin] of writes) if (!(await choose(name, pin))) return
  }

  // A pin on an outside provider waits for the yes that names it and where the text goes.
  function choosePin(key, name, pin, writes = [[name, pin]]) {
    const p = pin && providerOf(pin.machine, pin.provider)
    asking = null
    if (external(p) && p.state.allowed !== 'yes') {
      asking = {key, writes, pin, provider: p}
      wanted = 'consent:yes'
      return render()
    }
    return write(writes)
  }
  // The card that a chat shows for the same yes. said: the picker above already says that the connection changed.
  function consentBox(said) {
    const {key, writes, pin, provider} = asking
    const from = machineOf(pin.machine)?.name ?? pin.machine
    const box = node('div', 'ls-consent')
    if (!said && changed(provider)) box.append(node('p', 'ls-problem', CHANGED))
    if (provider.note) box.append(node('p', 'ls-problem', provider.note))
    if (provider.tool) box.append(node('p', '', 'Luma will start ' + started(provider.tool)))
    veil(box, linkStyle(document))
    const row = {
      id: `${pin.machine}/${provider.provider}`,
      machine: pin.machine,
      machineName: from,
      provider: provider.provider,
      type: provider.type,
      label: provider.label,
      to: provider.to
    }
    const card = aiChoice(
      document,
      {machine: from, found: [row], unable: []},
      {
        allow: async () => {
          asking = null
          wanted = key + ':provider'
          const ok = await choose(`providers.consent.${pin.machine}.${pin.provider}`, {
            name: provider.label,
            to: provider.to
          })
          if (ok) await write(writes)
        },
        other: () => {
          asking = null
          wanted = key + ':provider'
          render()
        }
      }
    )
    const answers = [card.buttons[0], card.node.childNodes[card.node.childNodes.length - 1]]
    for (const [at, made] of answers.entries())
      keyed(made, at ? 'consent:no' : 'consent:yes').className = at ? 'btn' : 'btn primary'
    box.append(card.node)
    return box
  }

  // ------------------------------------------------------------ models, a page at a time
  async function loadModels(key, machine, provider, {query = '', cursor = null} = {}) {
    const id = key + '|' + machine + '/' + provider
    const before = pages.get(id)
    const entry = {items: cursor ? before.items : [], next: null, query, loading: true}
    pages.set(id, entry)
    try {
      const got = await call('providers.models', {machine, provider, cursor, query: query || null})
      if (disposed || pages.get(id) !== entry) return
      pages.set(id, {items: [...entry.items, ...got.items], next: got.next, query, loading: false})
    } catch (error) {
      if (disposed || pages.get(id) !== entry) return
      pages.set(id, {items: entry.items, next: null, query, loading: false})
      say('The models did not load. ' + wordsFor(error.code))
    }
    render()
  }

  // The model select of one provider. The model that stands is shown, offered or not.
  function modelSelect(key, machine, provider, model, gone, change) {
    const entry = pages.get(key + '|' + machine + '/' + provider.provider)
    /** @type {any[][]} */
    const options = [['', provider.type === 'cli' ? 'Agent default' : 'Default model']]
    for (const item of entry?.items ?? []) {
      if (item.model === 'undisclosed') continue
      const label = item.available ? item.label : `${item.label}. ${item.reason ?? 'Not available'}`
      options.push([item.model, label, !item.available])
    }
    if (model && !options.some(([id]) => id === model)) options.push([model, gone ? model + ' (not available)' : model])
    return select(key + ':model', 'Model', options, model ?? '', value => change(value || null))
  }
  // A name that the list has not: the program says whether it knows it.
  function otherModel(key, change) {
    const wrap = node('label', 'field')
    const made = keyed(node('input'), key + ':other')
    made.type = 'text'
    made.maxLength = 120
    made.addEventListener('change', () => made.value.trim() && change(made.value.trim()))
    wrap.append(node('span', '', 'Other model'), made)
    return wrap
  }
  function moreModels(key, machine, provider, label = 'More models') {
    const entry = pages.get(key + '|' + machine + '/' + provider)
    if (entry && (entry.loading || !entry.next)) return null
    return button(key + ':more', label, () =>
      loadModels(key, machine, provider, {query: entry?.query, cursor: entry?.next ?? null})
    )
  }
  function searchFor(key, machine, provider) {
    const id = key + '|' + machine + '/' + provider
    const entry = pages.get(id)
    if (!entry || (!entry.next && !entry.query && !fields.has(id))) return null
    let field = fields.get(id)
    if (!field) {
      field = searchField({
        label: 'Search models',
        clock,
        document,
        search: query => loadModels(key, machine, provider, {query}),
        show: () => {}
      })
      fields.set(id, field)
    }
    keyed(field.element.querySelector('input'), key + ':search')
    return field.element
  }

  const effortSelect = (key, efforts, value, change) => {
    const list = value && !efforts.includes(value) ? [...efforts, value] : efforts
    if (!list.length) return null
    return select(key, 'Effort', [['', 'Default effort'], ...list.map(id => [id, id])], value ?? '', next =>
      change(next || null)
    )
  }
  const modeName = (provider, id) => MODES[provider.provider]?.[id] ?? id
  // computer says where full access would hold. follows is the mode that an empty choice takes, and own offers the
  // program's own setting beside it.
  // unconfirmed says that the value shown is a full access that nobody pressed for, and what that means here.
  const modeSelect = (
    key,
    label,
    provider,
    value,
    change,
    {computer, follows = null, own = false, unconfirmed = /** @type {string | null} */ (null)}
  ) => {
    const names = MODES[provider.provider] ?? {}
    // 'default' is the program's own, unless the program has a mode of that name.
    const ids = provider.modes.filter(id => id !== 'default' || names.default).sort((a, b) => rank(a) - rank(b))
    if (value && value !== 'default' && !ids.includes(value)) ids.push(value)
    if (!ids.length) return null
    const applies = follows && (follows !== 'default' || names.default) ? follows : null
    const options = [['', applies ? `Follow the default (${modeName(provider, applies)})` : OWN_SETTING]]
    if (!names.default && (value === 'default' || (own && applies))) options.push(['default', OWN_SETTING])
    options.push(...ids.map(id => [id, modeName(provider, id)]))
    const field = select(key, label, options, value ?? '', next => {
      widening = null
      if (!FULL.includes(next)) return change(next || null)
      // The mode that stands already is written by its button alone.
      if (next === value) return
      widening = {key, mode: next}
      wanted = key + ':full:no'
      render()
    })
    const asked = widening?.key === key ? widening.mode : null
    const waits = !asked && unconfirmed && FULL.includes(value) ? value : null
    if (!asked && !waits) return field
    const box = node('div', 'ls-consent')
    if (waits) box.append(node('p', 'ls-problem', unconfirmed))
    box.append(node('p', '', fullWords(provider.label, computer)), node('p', '', FULL_REACH))
    box.append(
      button(
        key + ':full:yes',
        'Use full access',
        () => {
          widening = null
          wanted = key
          change(asked ?? waits)
        },
        'primary'
      )
    )
    if (asked)
      box.append(
        button(key + ':full:no', 'Cancel', () => {
          widening = null
          wanted = key
          render()
        })
      )
    const both = node('div', 'ls-picker')
    both.append(field, box)
    return both
  }

  // The mode of a picker's pin. The one list of AIs keeps it as the program's default, so that it holds in every chat
  // and after a change of the AI and back.
  function pinMode(key, name, main, pin, p, pick) {
    const machine = machineOf(pin.machine)
    const program = {model: null, effort: null, modes: {}, ...p.program}
    const computer = machine?.name ?? pin.machine
    if (!main) {
      const feature = data.features.find(one => name === 'route.feature.' + one.action)?.feature
      const listed = {...data, choices: data.choices.filter(one => one.name !== name)}
      // A step of a workflow reads what the workflows do, and it and the tasks read the AI of tasks.
      const tasks = name === 'step' || name === AGENTS || name.startsWith('route.machine.')
      const follows = chosenMode(listed, {
        machine: pin.machine,
        provider: pin.provider,
        feature: name === 'step' ? 'goals' : (feature ?? 'chat'),
        purpose: tasks && feature !== 'schedules' ? 'machine-run' : 'reasoning-only'
      })
      return modeSelect(key, 'Permission mode', p, pin.mode, mode => pick(withMode(pin, mode)), {
        computer,
        follows,
        own: name.startsWith('route.chat.'),
        // A step holds no mark: its drawing keeps the mode alone.
        unconfirmed: name === 'step' || pin.confirmed ? null : PIN_WAITS
      })
    }
    const change = async mode => {
      const modes = {...program.modes}
      if (mode) modes.default = mode
      else delete modes.default
      if (pin.mode) await pick(withMode(pin, null))
      const pressed = FULL.includes(mode)
      await choose(`providers.program.${pin.machine}.${pin.provider}`, withModes(program, modes, pressed))
    }
    const confirmed = pin.mode ? pin.confirmed : program.confirmed
    return modeSelect(key, 'Permission mode', p, pin.mode ?? program.modes.default ?? null, change, {
      computer,
      unconfirmed: confirmed ? null : pin.mode ? PIN_WAITS : DEFAULT_WAITS
    })
  }

  // One choice of a route: provider, then model, effort and mode.
  // main is the one list of AIs: it writes both values. follows says that the pin shown is the main list's own.
  function picker({key, name, title, purpose, empty = 'Not set', planner = false, main = false, follows = false}) {
    const choice = choiceOf(name),
      held = choice?.pin ?? null,
      pin = follows && samePin(held, choiceOf(PLANNER)?.pin) ? null : held
    const pick = next => (main ? choosePin(key, name, next, both(next)) : choosePin(key, name, next))
    const box = node('div', 'ls-picker')
    /** @type {any[][]} */
    const options = [['', empty]]
    const reuse = planner && choiceOf(PLANNER)?.pin
    if (reuse) options.push(['planner', 'Use AI provider settings'])
    for (const machine of machines())
      for (const p of machine.providers) {
        // A phone's own AI is a choice of a chat alone.
        if (p.provider === 'phone' && !name.startsWith('route.chat.')) continue
        const holds = purpose ? p.holds.includes(purpose) : p.holds.length > 0
        if (!holds && p.holds.length) continue
        const off = !holds || p.state.found !== 'yes' || p.state.ready === 'no' || p.state.available === 'no'
        const label = `${p.label} on ${machine.name}`
        const count = main && p.models ? ` · ${p.models} ${p.models === 1 ? 'model' : 'models'}` : ''
        options.push([
          machine.id + '/' + p.provider,
          off ? `${label}. ${p.reason ?? 'Not available'}` : label + count,
          off
        ])
      }
    const value = pin ? pin.machine + '/' + pin.provider : ''
    if (pin && !options.some(([id]) => id === value)) options.push([value, `${pin.provider} (not available)`])
    box.append(
      select(key + ':provider', title, options, value, next => {
        if (next === 'planner') return pick({...reuse})
        if (!next) {
          const same = follows && choiceOf(PLANNER)?.pin
          return pick(same && runs(same) ? {...same} : null)
        }
        const [machine, provider] = next.split('/')
        pick({machine, provider, model: null, effort: null, mode: null})
      })
    )
    const p = pin && providerOf(pin.machine, pin.provider)
    // A phone's own AI has one model and nothing to set.
    if (p?.provider === 'phone') box.append(node('p', 'ls-hint', 'It answers each message on its own.'))
    else if (p) {
      const entry = pages.get(key + '|' + value)
      if (!entry) loadModels(key, pin.machine, pin.provider)
      const set = change => pick({...pin, ...change})
      const gone = choice.explained?.available === false
      const item = entry?.items.find(found => found.model === (pin.model ?? 'undisclosed'))
      const efforts = item?.efforts?.length ? item.efforts : p.efforts
      box.append(
        ...[
          searchFor(key, pin.machine, pin.provider),
          modelSelect(key, pin.machine, p, pin.model, gone, model => set({model})),
          moreModels(key, pin.machine, pin.provider),
          p.type === 'cli' ? otherModel(key, model => set({model})) : null,
          effortSelect(key + ':effort', efforts, pin.effort, effort => set({effort})),
          pinMode(key + ':mode', name, main, pin, p, pick)
        ].filter(Boolean)
      )
    }
    const reason = choice?.explained?.reason
    const moved = !!p && changed(p)
    if (moved && reason !== CHANGED) box.append(node('p', 'ls-problem', CHANGED))
    if (reason) box.append(node('p', 'ls-problem', reason))
    if (asking?.key === key) box.append(consentBox(moved || reason === CHANGED))
    return box
  }

  return {
    root,
    node,
    keyed,
    button,
    select,
    checkbox,
    picker,
    choosePin,
    both,
    modelSelect,
    moreModels,
    otherModel,
    effortSelect,
    modeSelect,
    say,
    call,
    choose,
    render,
    refresh,
    get data() {
      return data
    },
    get asking() {
      return asking
    },
    // What the models said is read again, after a scan or a new key.
    forget() {
      pages.clear()
    },
    dispose() {
      disposed = true
      for (const field of fields.values()) field.dispose()
      root.remove()
    }
  }
}

function mount(host, shell, ports) {
  const document = host.ownerDocument
  const ui = editor(document, shell, ports, draw)
  const {node, button, checkbox} = ui
  /** @type {any} */
  let close = null
  /** @type {any} */
  let opener = null
  /** @type {any} */
  let keys = null
  let parked = false,
    shown = false,
    disposed = false
  /** @type {any} */
  let checked = null
  // The page in the form of the dialog it took the place of: the line of news and Close stand under it.
  ui.root.className += ' ls-page'
  const foot = node('footer', 'ls-foot')
  const closing = node('button', 'btn', 'Close')
  closing.type = 'button'
  closing.addEventListener('click', () => shut())
  foot.append(ui.root.childNodes[0], closing)
  ui.root.append(foot)
  // Which of the folded groups the person opened, kept over a new draw.
  const opened = new Set()
  ui.root.setAttribute('role', 'group')
  ui.root.setAttribute('aria-label', 'Luma intelligence')

  const back = () => {
    if (opener?.isConnected) opener.focus()
  }
  function open() {
    opener = document.activeElement
    close = shell.modal(ui.root)
    shown = true
    const dialog = ui.root.closest?.('dialog')
    // Closed by the person, with Escape or the shell's own control.
    dialog?.addEventListener(
      'close',
      () => {
        if (ui.root.parentNode !== dialog) return
        shown = false
        back()
      },
      {once: true}
    )
    ui.render()
    ui.refresh()
  }
  function shut() {
    closeKeys()
    if (!shown) return
    shown = false
    close?.()
    back()
  }

  // ------------------------------------------------------------ keys and addresses
  function closeKeys() {
    keys?.picker.destroy()
    keys = null
  }
  async function openKeys() {
    if (keys) return
    const root = node('div', 'model-settings')
    let form
    try {
      form = await ports.keyForm()
    } catch {
      ui.say('The form for keys did not load. Try again.')
      return
    }
    if (disposed || keys) return
    keys = {root, picker: null}
    ui.render()
    keys.picker = form.modelPicker({
      root,
      api: (op, data) => shell.today(op, data),
      dialog: ui.root.closest?.('dialog'),
      state: () => shell.state(),
      refresh: async () => ui.refresh()
    })
  }
  async function saveKeys() {
    const changes = await keys?.picker.save()
    if (!changes) return
    closeKeys()
    ui.forget()
    ui.say('Saved.')
    await ui.refresh()
  }

  // ------------------------------------------------------------ the servers of the coordinator
  // What is typed stands here, so that a draw loses none of it.
  const server = {name: '', endpoint: '', trust: false}
  const skill = {id: /** @type {string | null} */ (null), name: '', detail: ''}
  const listed = new Map()
  let removing = /** @type {string | null} */ (null)
  let busy = false

  // A field that keeps its text in the draft.
  function field(key, label, draft, name, tag = 'input') {
    const wrap = node('label', 'field')
    const made = ui.keyed(node(tag), key)
    made.value = draft[name]
    made.addEventListener('input', () => {
      draft[name] = made.value
      // A yes was for the server as it was typed then.
      if (draft === server) {
        server.trust = false
        const yes = ui.root.querySelector('.ls-trust input')
        if (yes) yes.checked = false
      }
    })
    wrap.append(node('span', '', label), made)
    return wrap
  }

  // One change at a time, and the list is read again after it.
  async function change(entry, input, done) {
    if (busy) return false
    busy = true
    let made = false
    try {
      await ui.call(entry, input)
      made = true
      ui.say(done)
    } catch (error) {
      ui.say(error.code === 'unreachable' ? 'The server did not answer.' : wordsFor(error.code))
    }
    busy = false
    await ui.refresh()
    return made
  }

  async function listTools(id) {
    listed.set(id, null)
    ui.render()
    try {
      const {tools} = await ui.call('providers.connector.tools', {id})
      listed.set(id, tools)
    } catch (error) {
      listed.delete(id)
      ui.say(error.code === 'unreachable' ? 'The server did not answer.' : wordsFor(error.code))
    }
    if (!disposed) ui.render()
  }

  function serverBox(own, {id, name}) {
    const box = node('div', 'ls-picker')
    box.append(
      node('h4', '', name),
      button('server:tools:' + id, 'Choose tools', () => listTools(id))
    )
    if (own)
      box.append(
        button(
          'server:remove:' + id,
          removing === id ? 'Confirm removal' : 'Remove',
          async () => {
            if (removing !== id) {
              removing = id
              return ui.render()
            }
            removing = null
            listed.delete(id)
            await change('providers.connector.remove', {id}, 'Server removed.')
          },
          'danger'
        )
      )
    const tools = listed.get(id)
    if (tools === null) box.append(loadingRows(document, 'Loading tools', 'compact'))
    if (tools?.length === 0) box.append(node('p', '', 'This server has no read-only tool.'))
    for (const tool of tools ?? [])
      box.append(
        checkbox('tool:' + tool.id, `${tool.name}: ${tool.description}`, tool.allowed, async on => {
          const chosen = tools.filter(each => (each.id === tool.id ? on : each.allowed)).map(each => each.id)
          if (await change('providers.connector.allow', {id, tools: chosen}, 'Saved.')) tool.allowed = on
          // A refused choice is read again: the server's tools may have changed.
          else return listTools(id)
          ui.render()
        })
      )
    return box
  }

  function serverForm() {
    const yes = checkbox('server:trust', 'I trust this server', server.trust, on => (server.trust = on))
    yes.className += ' ls-trust'
    return [
      field('server:name', 'Server name', server, 'name'),
      field('server:endpoint', 'Server address, such as http://127.0.0.1:3000/mcp', server, 'endpoint'),
      yes,
      button(
        'server:add',
        'Add server',
        async () => {
          if (!server.trust) return ui.say('Tick the box to trust this server first.')
          const input = {name: server.name.trim(), endpoint: server.endpoint.trim(), consent: true}
          if (!(await change('providers.connector.add', input, 'Server added. Choose its tools.'))) return
          Object.assign(server, {name: '', endpoint: '', trust: false})
          ui.render()
        },
        'primary'
      )
    ]
  }

  function servers() {
    const data = ui.data
    const own = shell.surface === 'app'
    const where = data.machines.find(m => m.id === data.own)?.name ?? 'the coordinator'
    return group(
      'servers',
      'MCP servers',
      data.servers?.length ? String(data.servers.length) : '',
      node('p', 'ls-hint', `Servers on ${where}. Luma uses only the read-only tools that you allow.`),
      ...(data.servers ?? []).map(each => serverBox(own, each)),
      ...(own ? serverForm() : [node('p', 'ls-hint', `Add or remove servers in Luma on ${where}`)])
    )
  }

  // ------------------------------------------------------------ the AI tools of the coordinator
  const added = {name: '', file: '', args: ''}

  // The row names the file, so its Allow is the yes for that file.
  function toolBox(machine, p) {
    const {tool} = p
    const box = node('div', 'ls-picker')
    const signIn = tool.signIn?.length ? 'Sign in on that computer if it asks: ' + tool.signIn.join(', ') : null
    box.append(node('h4', '', [p.label, tool.version].filter(Boolean).join(' ')), node('p', 'ls-hint', started(tool)))
    for (const said of [p.note, signIn]) if (said) box.append(node('p', 'ls-hint', said))
    if (p.state.allowed !== 'yes')
      box.append(
        button(
          'tool:allow:' + p.provider,
          `Allow ${p.label}`,
          () => ui.choose(`providers.consent.${machine.id}.${p.provider}`, {name: p.label, to: p.to}),
          'primary'
        )
      )
    if (tool.own && shell.surface === 'app')
      box.append(
        button('tool:remove:' + p.provider, `Remove ${p.label}`, () =>
          change('providers.tool.remove', {id: p.provider}, 'Removed.')
        )
      )
    return box
  }

  function aiTools() {
    const data = ui.data
    const machine = data.machines.find(m => m.id === data.own)
    const rows = (machine?.providers ?? []).filter(p => p.tool).map(p => toolBox(machine, p))
    const form =
      shell.surface === 'app'
        ? [
            field('tool:name', 'Tool name', added, 'name'),
            field('tool:file', 'Program file', added, 'file'),
            field('tool:args', 'Arguments that start its agent protocol', added, 'args'),
            button(
              'tool:add',
              'Add an AI tool',
              async () => {
                const input = {
                  name: added.name.trim(),
                  file: added.file.trim(),
                  args: added.args.split(/\s+/).filter(Boolean)
                }
                if (!input.name || !input.file) return ui.say('Give the tool a name and its program file.')
                if (!(await change('providers.tool.add', input, 'Added.'))) return
                Object.assign(added, {name: '', file: '', args: ''})
                await scan()
              },
              'primary'
            )
          ]
        : [node('p', 'ls-hint', `Add one in Luma on ${machine?.name ?? 'the coordinator'}`)]
    return [node('h3', '', 'AI tools'), ...rows, ...form]
  }

  // ------------------------------------------------------------ the sections
  async function scan() {
    ui.say('Looking again…')
    const machines = ui.data.machines.filter(m => m.hosts)
    try {
      await Promise.all(machines.map(m => ui.call('providers.refresh', {machine: m.id})))
    } catch (error) {
      ui.say(wordsFor(error.code))
      return
    }
    // The scan goes on after the answer, so the list is read again as it comes in.
    for (const wait of SCAN_WAITS) {
      await ports.clock.sleep(wait)
      if (disposed || parked) return
      ui.forget()
      await ui.refresh()
    }
    ui.say('Looked again.')
  }

  function group(id, title, aside, ...children) {
    const made = node('details', 'ls-group ls-' + id)
    made.open = opened.has(id)
    made.addEventListener('toggle', () => (made.open ? opened.add(id) : opened.delete(id)))
    const head = ui.keyed(node('summary'), 'group:' + id)
    head.append(node('strong', '', title), node('bdi', '', aside))
    made.append(head, ...children.filter(Boolean))
    return made
  }

  function programDefaults(machine, p) {
    const key = `program:${machine.id}:${p.provider}`,
      name = `providers.program.${machine.id}.${p.provider}`
    const value = {model: null, effort: null, modes: {}, ...p.program}
    const set = change => ui.choose(name, {...value, ...change})
    const mode = (which, label) =>
      ui.modeSelect(
        `${key}:mode:${which}`,
        label,
        p,
        value.modes[which] ?? null,
        next => {
          const modes = {...value.modes}
          if (next) modes[which] = next
          else delete modes[which]
          ui.choose(name, withModes(value, modes, FULL.includes(next)))
        },
        {
          computer: machine.name,
          follows:
            which === 'default' || (FULL.includes(value.modes.default) && !value.confirmed)
              ? null
              : (value.modes.default ?? null),
          unconfirmed: value.confirmed ? null : DEFAULT_WAITS
        }
      )
    const box = node('div', 'ls-picker')
    box.append(
      ...[
        node('h4', '', `${p.label} on ${machine.name}`),
        ui.modelSelect(key, machine.id, p, value.model, false, model => set({model})),
        ui.moreModels(key, machine.id, p.provider, 'List models'),
        ui.otherModel(key, model => set({model})),
        ui.effortSelect(key + ':effort', p.efforts, value.effort, effort => set({effort})),
        mode('default', 'Permission mode'),
        ...ui.data.features.map(f => mode(f.feature, 'Permission mode for ' + f.label))
      ].filter(Boolean)
    )
    // Said before any run: a held step of this program cannot reach the person (Contract 5.10).
    if (p.asks === false) {
      const said = node('p', 'meta', 'This version cannot ask you')
      said.dataset.key = key + ':asks'
      box.append(said)
    }
    return box
  }

  function skills() {
    const shown = ui.data.shown ?? {custom: [], enabled: []}
    const same = row => [row.kind, ...[row.name, row.via].map(v => v.normalize('NFKC').toLowerCase().trim())].join('\n')
    const custom = new Set(shown.custom.map(same))
    const rows = [
      ...shown.custom.map(row => ({row, own: true, on: row.enabled})),
      ...(ui.data.detected ?? [])
        .filter(row => !custom.has(same(row)))
        .map(row => ({row, own: false, on: shown.enabled.includes(row.id)}))
    ].sort((a, b) => a.row.name.trim().localeCompare(b.row.name.trim()))
    const toggle = ({row, own}, on) =>
      ui.choose('providers.shown', {
        custom: own ? shown.custom.map(held => (held.id === row.id ? {...held, enabled: on} : held)) : shown.custom,
        enabled: own ? shown.enabled : on ? [...shown.enabled, row.id] : shown.enabled.filter(id => id !== row.id)
      })
    const list = node('div', 'ls-list')
    const written = ({row, own}) => own && row.kind === 'skill' && row.via === 'Luma'
    const drop = id =>
      ui.choose('providers.shown', {custom: shown.custom.filter(held => held.id !== id), enabled: shown.enabled})
    for (const entry of rows) {
      list.append(
        checkbox('skill:' + entry.row.id, `${entry.row.name} · ${entry.row.via}`, entry.on, on => toggle(entry, on))
      )
      if (!written(entry)) continue
      const {id, name, detail} = entry.row
      list.append(
        button('own:edit:' + id, 'Edit ' + name, () => {
          Object.assign(skill, {id, name, detail})
          ui.render()
        }),
        button(
          'own:remove:' + id,
          removing === id ? 'Confirm removal' : 'Remove ' + name,
          async () => {
            if (removing !== id) {
              removing = id
              return ui.render()
            }
            removing = null
            if (skill.id === id) Object.assign(skill, {id: null, name: '', detail: ''})
            await drop(id)
          },
          'danger'
        )
      )
    }
    return group(
      'skills',
      'Skills & connectors',
      `${rows.filter(row => row.on).length} of ${rows.length} enabled`,
      node('h3', '', 'Installed skills and connectors'),
      node('p', 'ls-hint', SKILLS),
      ui.data.detected === null && node('p', '', 'Luma has not looked yet.'),
      ui.data.detected === null && button('skills:scan', 'Scan again', scan),
      list,
      ...skillForm(shown)
    )
  }

  // A new skill, or the one that Edit took up: its name and its plain instructions.
  function skillForm(shown) {
    const save = async () => {
      const row = {name: skill.name.trim(), detail: skill.detail.trim()}
      if (!row.name || !row.detail) return ui.say('Give the skill a name and instructions.')
      // At most 24 are on at once. One more is saved switched off.
      const on = shown.custom.filter(held => held.enabled).length + shown.enabled.length
      const custom = skill.id
        ? shown.custom.map(held => (held.id === skill.id ? {...held, ...row} : held))
        : [
            ...shown.custom,
            {id: 'skill-' + crypto.randomUUID(), kind: 'skill', via: 'Luma', origin: 'custom', enabled: on < 24, ...row}
          ]
      if (!(await ui.choose('providers.shown', {custom, enabled: shown.enabled}))) return
      Object.assign(skill, {id: null, name: '', detail: ''})
      ui.render()
    }
    return [
      node('h4', '', skill.id ? 'Change the skill' : 'New skill'),
      field('own:name', 'Skill name', skill, 'name'),
      field('own:detail', 'Instructions', skill, 'detail', 'textarea'),
      button('own:save', 'Save skill', save, 'primary'),
      skill.id &&
        button('own:cancel', 'Cancel', () => {
          Object.assign(skill, {id: null, name: '', detail: ''})
          ui.render()
        })
    ]
  }

  function connections() {
    const data = ui.data
    const list = node('ul', 'ls-list')
    for (const c of data.connections) {
      const text = [c.label, c.model, c.hasKey ? 'Key saved' : 'No key'].filter(Boolean).join(' · ')
      list.append(node('li', '', text))
    }
    const own = data.machines.find(m => m.id === data.own)?.name ?? 'the coordinator'
    const form = []
    if (shell.surface !== 'app') form.push(node('p', 'ls-hint', `Add keys in Luma on ${own}`))
    else if (keys) form.push(keys.root, button('keys:save', 'Save', saveKeys, 'primary'))
    else if (data.canConnect && ports.keyForm) form.push(button('keys', 'Add or change keys', openKeys))
    return group('connections', 'Manage AI connections', '', list, ...form)
  }

  const word = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`
  const mainPin = () => ui.data.choices.find(c => c.name === PLANNER)?.pin ?? null
  const usable = p => p.state.found === 'yes' && p.state.ready !== 'no' && p.state.available !== 'no'
  // Every AI that could answer a chat, the one chosen aside.
  function others() {
    const pin = mainPin()
    return ui.data.machines.flatMap(machine =>
      machine.providers
        .filter(p => p.provider !== 'phone' && (p.holds.includes('reasoning-only') || !p.holds.length))
        .filter(p => !(pin && pin.machine === machine.id && pin.provider === p.provider))
        .map(p => ({machine, p}))
    )
  }
  const chooseAi = (machine, p) => {
    const pin = {machine: machine.id, provider: p.provider, model: null, effort: null, mode: null}
    return ui.choosePin('planner', PLANNER, pin, ui.both(pin))
  }
  const needsYes = p => (p.type === 'api' || p.type === 'cli') && p.state.allowed !== 'yes'
  const named = (machine, p) => p.label + (ui.data.machines.length > 1 ? ' on ' + machine.name : '')

  function alternatives() {
    const all = others()
    if (!all.length) return null
    const box = node('div', 'ls-others')
    const row = node('div', '')
    row.append(node('span', '', 'Also available'))
    for (const {machine, p} of all.filter(one => usable(one.p))) {
      const text = named(machine, p) + (p.models ? ' · ' + word(p.models, 'model') : '')
      row.append(
        button(`alt:${machine.id}/${p.provider}`, needsYes(p) ? 'Allow ' + text : text, () => chooseAi(machine, p))
      )
    }
    box.append(row)
    for (const {machine, p} of all.filter(one => !usable(one.p))) {
      const more = node('details', '')
      more.append(node('summary', '', named(machine, p) + ' · Needs setup'), node('p', '', p.reason ?? 'Not available'))
      box.append(more)
    }
    return box
  }

  // What the chosen AI is now and what goes to it.
  function standing() {
    // With no choice of the person's, the one that answers now.
    const live = shell.state()?.intelligence
    const pin = mainPin() ?? (live?.enabled && live.provider ? {machine: ui.data.own, provider: live.provider} : null)
    const machine = pin && ui.data.machines.find(m => m.id === pin.machine)
    const p = machine && machine.providers.find(one => one.provider === pin.provider)
    if (!p) return []
    const ready = usable(p) && p.state.allowed === 'yes'
    const said = ready ? `Available · Runs on ${machine.name}.` : (p.reason ?? 'Not available')
    const takes =
      p.type === 'cli'
        ? `${p.label} receives your messages and recent context, and works with its own tools and settings.`
        : `${p.label} receives messages, recent context and tool results.`
    return [node('p', ready ? 'ls-ready' : 'ls-problem', said), node('p', 'ls-hint', takes)]
  }

  // Ask the chosen AI for one short answer, when a person presses for it.
  async function checkConnection(of) {
    checked = {of, text: 'Checking the saved provider…', busy: true}
    ui.render()
    let said
    try {
      said = await ui.call('providers.check', {})
    } catch (error) {
      said = {ok: false, code: error.code}
    }
    checked = {
      of,
      text: said.ok
        ? 'The provider answered.'
        : (WORDS[said.code] ?? `The provider did not answer (${said.code ?? 'unknown'}).`),
      problem: !said.ok
    }
    if (!disposed) ui.render()
  }

  function connectionCheck() {
    const pin = mainPin()
    const live = shell.state()?.intelligence
    const name = pin?.provider ?? (live?.enabled ? live.provider : null)
    const machine = ui.data.machines.find(m => m.id === (pin?.machine ?? ui.data.own))
    const p = machine?.providers.find(one => one.provider === name)
    if (!ui.data.on || !p || !usable(p) || p.state.allowed !== 'yes') return []
    const of = JSON.stringify([machine.id, name, pin?.model ?? null])
    const row = node('div', 'ls-checking')
    const press = button('check', 'Check connection', () => checkConnection(of))
    press.disabled = checked?.busy === true
    row.append(
      node(
        'small',
        'ls-hint',
        'Sends one synthetic prompt to the saved provider. Uses no chats, files or Luma tools. Allow up to 20 seconds. External charges may apply.'
      ),
      press
    )
    const result = node('p', checked?.problem ? 'ls-problem' : 'ls-hint', checked?.of === of ? checked.text : '')
    result.setAttribute('role', 'status')
    return [row, result]
  }

  // What was found on the coordinator, and the AI tools that the owner can add to it.
  function found() {
    const data = ui.data
    const own = data.machines.find(m => m.id === data.own)
    const providers = own?.providers ?? []
    const list = (title, rows) => {
      if (!rows.length) return []
      const made = node('ul', 'ls-found')
      for (const p of rows) {
        const chosen = mainPin()?.machine === own.id && mainPin()?.provider === p.provider
        const item = node('li', '')
        const dot = node('span', 'ls-dot' + (usable(p) ? (needsYes(p) ? ' present' : ' ready') : ''))
        const text = node('div', '')
        const state = !usable(p) ? 'Needs setup' : needsYes(p) ? 'Not allowed yet' : 'Available'
        text.append(
          node('b', '', p.label),
          node('span', 'ls-state', state),
          node('small', '', usable(p) ? word(p.models, 'model') : (p.reason ?? 'Not available'))
        )
        item.append(dot, text)
        if (usable(p) && (p.holds.includes('reasoning-only') || !p.holds.length)) {
          const word = chosen ? 'Selected' : needsYes(p) ? 'Allow' : 'Choose'
          const press = button('found:' + p.provider, word, () => chooseAi(own, p))
          press.className = 'ls-link'
          press.disabled = chosen
          item.append(press)
        }
        made.append(item)
      }
      return [node('h3', '', title), made]
    }
    const local = providers.filter(p => p.type === 'local'),
      clis = providers.filter(p => p.type === 'cli')
    const seen = Math.max(0, ...providers.map(p => p.seenAt || 0))
    const when = seen
      ? `Last checked ${new Date(seen).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})}.`
      : 'Not checked yet.'
    const models = local.reduce((sum, p) => sum + p.models, 0)
    return group(
      'computer',
      'On this computer',
      `${word(clis.length, 'CLI')} · ${word(models, 'model')}`,
      node('p', 'ls-hint', when),
      ...list('Models on this computer', local),
      ...list('Command-line tools', clis),
      ...aiTools()
    )
  }

  // Who answers now, in the words of the card that stood at the top.
  function primary() {
    const data = ui.data
    const pin = mainPin()
    const machine = data.machines.find(m => m.id === (pin?.machine ?? data.own))
    const chosen = pin && machine?.providers.find(p => p.provider === pin.provider)
    const live = shell.state()?.intelligence
    const some = data.machines.some(m => m.providers.some(p => usable(p) && p.state.allowed === 'yes'))
    const name = pin
      ? [chosen?.label ?? pin.provider, pin.model].filter(Boolean).join(' · ')
      : (live?.enabled && live.name) || (some ? 'Luma decides' : 'Not set')
    const card = node('section', 'ls-card')
    const said = node('p', '')
    said.append(
      node('span', '', `Use your own AI on ${machine?.name ?? 'this computer'}. `),
      node('strong', '', 'Luma is free. No extra subscription.'),
      node('span', '', ' Your provider’s rates and limits still apply.')
    )
    card.append(node('b', '', data.on ? 'Primary provider · ' + name : 'Luma intelligence is off'), said)
    if (!data.on && shell.surface === 'app') card.append(node('p', '', 'Turn it on in Chat and profile.'))
    return card
  }

  function draw() {
    const data = ui.data
    const app = shell.surface === 'app'
    const own = data.machines.find(m => m.id === data.own)
    const line = node('div', 'ls-line')
    line.append(node('b', '', 'AI provider'))
    if (app) {
      const again = button('scan', 'Scan this computer', scan)
      again.className = 'ls-link ls-scan'
      line.append(again)
    }
    const main = ui.picker({
      key: 'planner',
      name: PLANNER,
      title: 'AI provider',
      purpose: 'reasoning-only',
      empty: 'Luma decides',
      main: true
    })
    main.className += ' ls-main'
    return [
      primary(),
      // The app has this switch in Chat and profile. The portal has no other place for it.
      !app && checkbox('on', 'Luma intelligence is on', data.on, on => ui.choose('providers.on', on)),
      line,
      main,
      alternatives(),
      ...standing(),
      connections(),
      ...connectionCheck(),
      group(
        'routing',
        'Models by feature',
        own ? [own.name, PLATFORMS[own.platform]].filter(Boolean).join(' · ') : '',
        ui.picker({
          key: 'agents',
          name: AGENTS,
          title: 'Approved Agent tasks',
          purpose: 'machine-run',
          empty: 'Use AI provider settings',
          follows: true
        }),
        ...data.features.map(f =>
          ui.picker({
            key: 'feature:' + f.action,
            name: 'route.feature.' + f.action,
            title: f.label,
            purpose: null,
            empty: 'Follow the default'
          })
        ),
        node('h3', '', 'For each machine'),
        ...data.machines.map(m =>
          ui.picker({
            key: 'machine:' + m.id,
            name: 'route.machine.' + m.id,
            title: m.name,
            purpose: 'machine-run',
            empty: 'Use Approved Agent tasks',
            planner: true
          })
        ),
        node('h3', '', 'Defaults of each program'),
        ...data.machines.flatMap(m => m.providers.filter(p => p.type === 'cli').map(p => programDefaults(m, p))),
        !app && button('scan', 'Scan coordinator', scan)
      ),
      skills(),
      found(),
      servers()
    ].filter(Boolean)
  }

  open()

  return {
    // A mount hands in a seed, a change of state does not. Only a mount, or a park before it, opens the dialog again.
    update(...args) {
      if (disposed || (!parked && args.length < 2)) return
      if (!parked && shown && ui.root.isConnected) return
      parked = false
      open()
    },
    park() {
      parked = true
      shut()
    },
    dispose() {
      if (disposed) return
      disposed = true
      shut()
      ui.dispose()
    }
  }
}

// The small picker for one chat or one step. name is the setting that the choice is kept under.
export function scoped(host, {level, name, shell, clock}) {
  const document = host.ownerDocument
  const ui = editor(document, shell, {clock}, () => {
    const link = ui.button('scoped:change', 'Change the default', () => shell.go('agent-setup'))
    link.className = 'ls-link'
    return [
      ui.picker({
        key: 'scoped',
        name,
        title: level === 'chat' ? 'Model for this chat' : 'Model for this step',
        purpose: null,
        empty: 'Use the default'
      }),
      link
    ]
  })
  veil(ui.root, sheets(document, styles))
  host.append(ui.root)
  ui.render()
  ui.refresh()
  return {dispose: () => ui.dispose()}
}

// The picker of one workflow step (Contract 5.18). Nothing is kept as a setting: the answer goes back to the step, as
// {choice} to set, {choice: null} to follow the default, or nothing where it was closed.
/** @param {{shell: any, document: any, target: string, choice?: any, inherited?: any, signal?: AbortSignal, clock?: any}} step */
export function stepChoice({shell, document, target, choice, inherited, signal, clock}) {
  if (signal?.aborted) return Promise.resolve(undefined)
  const name = 'step'
  const pin = choice && {
    machine: target,
    provider: choice.id,
    model: choice.model ?? null,
    effort: choice.effort ?? null,
    mode: choice.permission ?? null
  }
  const local = {name, machine: target, pin: pin ?? null}
  const timed = clock ?? {now: Date.now, sleep: ms => new Promise(done => setTimeout(done, ms))}
  return new Promise(resolve => {
    let done = false
    /** @type {any} */
    let close = null
    const finish = result => {
      if (done) return
      done = true
      signal?.removeEventListener('abort', cancel)
      // The dialog is shut while it still holds its content: an emptied one is no longer known to the app.
      close?.()
      ui.dispose()
      resolve(result)
    }
    const cancel = () => finish(undefined)
    const answer = () => {
      const made = local.pin
      if (!made) return {choice: null}
      // As it was: what the step holds is left as it is.
      if (made === pin) return {choice}
      const {provider: id, model, effort, mode: permission} = made
      return {
        choice: {id, ...(model && {model}), ...(effort && {effort}), ...(permission && {permission})}
      }
    }
    const ui = editor(
      document,
      shell,
      {clock: timed},
      () => {
        const apply = ui.button('step:apply', 'Apply', () => finish(answer()), 'primary')
        apply.disabled = !!ui.asking
        return [
          ui.picker({
            key: name,
            name,
            title: 'Model for this step',
            purpose: null,
            empty: inherited ? 'Use machine settings' : 'Machine default'
          }),
          apply
        ]
      },
      local
    )
    const back = ui.node('button', 'btn', 'Cancel')
    back.type = 'button'
    back.addEventListener('click', cancel)
    ui.root.append(back)
    veil(ui.root, sheets(document, styles))
    ui.root.setAttribute('role', 'group')
    ui.root.setAttribute('aria-label', 'AI settings')
    close = shell.modal(ui.root)
    const dialog = ui.root.closest?.('dialog')
    dialog?.addEventListener('close', () => ui.root.parentNode === dialog && cancel(), {once: true})
    signal?.addEventListener('abort', cancel, {once: true})
    ui.render()
    ui.refresh()
  })
}
