// Text that an agent or the hub brings is written with textContent alone.
import {loadingShell, sheets} from './loading-shell.js'
import {proofFlow} from './connector-proof.js'
import {pageClock} from './engine-client.js'

const LABEL = /^[a-z0-9][a-z0-9-]{0,31}$/
const AGENT_NAMES = ['claude', 'codex', 'gemini']
const NEEDS_FIELD = ['targets', 'providers', 'universes', 'automations']
const EVERY_PROGRAM = 'Every program of this user on this computer can use this access.'
const OWN_PROVIDER = 'What the agent reads goes on to its own provider.'
const OWN_NETWORK = 'An agent with its own network access can send out whatever it was allowed to read.'
const SHELL_WARNING = 'Running tasks is the same as a shell as this user, with Luma’s own data folder.'
const NOTHING = 'There is nothing to choose yet.'
const STATUS_WORDS = 'Check and stop its own requests'
const DOORS = {local: 'A program on that computer', paired: 'A program on a paired computer', hosted: 'A hosted agent'}
const AWAY = {900000: '15 minutes', 3600000: '1 hour', 86400000: '24 hours'}
const NOT_REACHED = 'This has not reached the computer. The agent there can still act.'
const ONLY_ON = 'The portal can end an agent only while the computer is on.'
const DAY_MS = 86400000
const DEVICE_ACTIONS = {
  timer: 'Start a timer',
  volume: 'Set the volume',
  window: 'Position a window',
  launch: 'Open named apps'
}
const day = time => new Date(time).toISOString().slice(0, 10)
const LINE_NAMES = {claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', other: 'Other agents'}
const SAME_PROGRAM = {
  claude: ['claude', 'claude-code'],
  codex: ['codex', 'codex-mcp-client'],
  gemini: ['gemini', 'gemini-cli-mcp-client']
}
// How often the list is read again while an agent has not been reached or has work running.
const POLL_MS = 3000,
  FRESH_MS = 2000

const WORDS = {
  signed_out: 'Sign in to Luma first, then try again.',
  invalid_input: 'Something here is not allowed. Check it and try again.',
  stale_revision: 'The access changed somewhere else. Look at it again, then try once more.',
  card_changed: 'This changed while you were confirming. Look at it and press again.',
  needs_person: 'Approve in the Luma app or in the portal.',
  limit_reached: 'A limit is reached. Finish or cancel another request, then try again.',
  coordinator_offline: 'The coordinator could not be reached. Check that it is running, then try again.',
  not_connected: 'The confirmation could not be completed. Start again in Luma.',
  unreachable: 'Luma did not answer. Check the connection and try again.',
  unsupported: 'This version cannot do that. Update Luma and try again.',
  not_found: 'That is no longer there. Look at the list again.',
  busy: 'Luma is busy. Try again in a moment.',
  restored: 'This came back from a backup. Use Resume to confirm it.',
  paused: 'This connection is paused. Resume it first.',
  ended: 'This connection has ended. Connect the agent again.',
  expired: 'The time ran out. Press the button again.',
  cancelled: 'Cancelled. Press again when you are ready.',
  closed: 'This page is no longer signed in. Open People again.'
}
const OUTCOMES = {
  interrupted: 'The Mac slept or was locked. Press again.',
  busy: 'Another request is open in Luma.',
  unavailable: 'This request is no longer open.'
}
const wordsFor = code => WORDS[code] ?? `That did not work (${code ?? 'unknown'}). Try again.`
const HITS = {
  limit_reached: 'Limit reached',
  budget_reached: 'Budget reached',
  unpriced_route: 'No price for a money limit'
}

export const styles = ['/connected-agents.css']
export const style = document => sheets(document, styles)

function maker(document) {
  return (name, props = {}, ...children) => {
    const node = document.createElement(name)
    if (name === 'button') node.className = 'btn' // the button of every page
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'text') node.textContent = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else if (key in node) node[key] = value
      else node.setAttribute(key, value === true ? '' : value)
    }
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false))
    return node
  }
}

const count = (number, one, many) => `${number} ${number === 1 ? one : many}`

function reportText(report) {
  const {label, state, stopped, withdrawn, delivered, spent, drafts, goals, schedules} = report
  const parts = [
    `${label} is ${state}.`,
    `Stopped ${count(stopped.length, 'request', 'requests')}, withdrew ${count(withdrawn.length, 'card', 'cards')}, ` +
      `${count(delivered.length, 'request was', 'requests were')} already handed over.`,
    `Spent ${count(spent.calls, 'model call', 'model calls')} (${spent.input} tokens in, ${spent.output} out).`
  ]
  if (drafts.length) parts.push(`${count(drafts.length, 'draft remains', 'drafts remain')}.`)
  if (goals.length) parts.push(`${count(goals.length, 'goal', 'goals')} paused.`)
  if (schedules.length) parts.push(`${count(schedules.length, 'schedule', 'schedules')} paused.`)
  return parts.join(' ')
}

const holds = (row, kind, by) => row.holds.some(hold => hold.kind === kind && (by === undefined || hold.by === by))

// The state in words and what to do next.
function stateWords(row, setting) {
  if (row.state !== 'ended' && row.asked)
    return row.asked.refused
      ? ['Not allowed', 'Press Allow if you change your mind.']
      : ['Waiting for your answer', 'Nothing of Luma is open to it until you allow it.']
  if (row.state === 'ended') return ['Ended', 'Connect an agent again to give it new access.']
  if (row.state === 'restored') return ['Restored from a backup', 'Resume to confirm it again.']
  if (row.state === 'suspended')
    return row.code === 'signed_out'
      ? ['Suspended', 'You signed out. Sign in again to use it, or Disconnect.']
      : ['Suspended', 'Resume to confirm it again.']
  if (row.state === 'paused' && holds(row, 'pause', 'portal-away'))
    return [
      `Paused. Luma had no contact with the portal for ${AWAY[row.away?.after] ?? 'the time you set'}.`,
      'Resume when you are ready.'
    ]
  if (row.state === 'paused')
    return holds(row, 'pause', 'idle')
      ? ['Paused after 90 days without use', 'Resume to confirm the access again.']
      : holds(row, 'pause', 'declines')
        ? ['Paused after three declines', 'Resume when you are ready.']
        : ['Paused', 'Resume when you are ready.']
  if (row.state === 'pending') return ['Waiting for approval', 'Finish the confirmation, or Disconnect.']
  if (!setting) return ['Connections is off', 'Turn Connections on to let it work.']
  return row.reached
    ? ['Reached', 'Nothing more to do.']
    : ['Waiting for the agent', 'Copy the line below into the agent and start it.']
}

// Choose… on the card of a program that asks: the form opens for it here, on this page or the next one mounted.
let chosen = null
const pages = new Set()
export function choose(connection) {
  chosen = connection
  for (const page of pages) page()
}

// The page a connection stands on. What no other machine holds is the coordinator's, so each stands on exactly one.
export function rowsOn(data, {machine, main}) {
  const others = new Set(data.machines.filter(one => !one.here).map(one => one.id))
  return data.rows.filter(row => (main ? !others.has(row.machine.id) : row.machine.id === machine))
}

// seed.record lets the portal end an agent while the computer is off. It is null in the app, and clock is for tests.
export function mount(host, SHELL, seed) {
  const document = host.ownerDocument,
    view = document.defaultView
  const clock = seed?.clock ?? pageClock
  const record = seed?.record ?? null
  // No seed means the coordinator's page.
  let machine = seed?.machine ?? null,
    main = seed?.main ?? true
  const h = maker(document)
  style(document)

  let data = null,
    disposed = false,
    parked = false,
    loading = null,
    again = false,
    lastRead = 0,
    wait = null,
    off = null,
    opened = null
  const sent = new Set() // handles that this page disconnected at the portal
  let form = null,
    job = null,
    lastFocus = null,
    ids = 0
  const rows = new Map() // connection -> {node, signature}
  const offRows = new Map()

  const status = h('p', {className: 'luma-agents-status', role: 'status'})
  const toolbar = h('div', {className: 'luma-agents-actions'})
  const notice = h('div', {className: 'luma-agents-notice', role: 'status'})
  const jobBox = h('div', {className: 'luma-agents-job', role: 'status'})
  const formBox = h('div')
  const addBox = h('div')
  const easyBox = h('div')
  const list = h('ul', {className: 'luma-agents-list'})
  const hint = h('p', {className: 'luma-agents-status'})
  const hostedBox = h('div', {className: 'luma-agents-hosted'})
  const offList = h('ul', {className: 'luma-agents-list'})
  const offWords = h('p', {})
  // What the portal shows while the computer does not answer: handles alone, and the words stand above them.
  const offRoot = h(
    'section',
    {className: 'luma-agents', 'aria-label': 'Connected agents'},
    h('h2', {text: 'Connected agents'}),
    h('p', {role: 'status', text: 'Your computer cannot be reached. From here you can only disconnect an agent.'}),
    offWords,
    offList
  )
  const root = h(
    'section',
    {className: 'luma-agents', 'aria-label': 'Connected agents'},
    h('h2', {text: 'Connected agents'}),
    status,
    hint,
    toolbar,
    notice,
    jobBox,
    formBox,
    easyBox,
    addBox,
    list,
    hostedBox
  )
  const shown = () => (off ? offRoot : root)
  function show(node) {
    skeleton?.ready(node)
    skeleton = null
    if (node.parentNode !== host) host.replaceChildren(node)
  }

  const call = (entry, input) => {
    const client = SHELL.engine
    return client ? client.call(entry, input) : Promise.reject(Object.assign(Error('closed'), {code: 'closed'}))
  }

  // The shell takes the nodes out and puts them back at each draw of the page. Focus comes back with them.
  for (const part of [root, offRoot])
    part.addEventListener('focusin', event => {
      lastFocus = event.target
    })
  const outside = event => {
    if (!shown().contains(event.target)) lastFocus = null
  }
  document.addEventListener('pointerdown', outside, true)
  function refocus() {
    if (lastFocus && shown().contains(lastFocus) && shown().isConnected && document.activeElement === document.body)
      lastFocus.focus({preventScroll: true})
  }

  function focusRow(connection) {
    const held = rows.get(connection)
    if (held) held.node.focus()
  }

  const say = (...lines) => {
    notice.replaceChildren(...lines.map(text => h('p', {text})))
    if (lines.length)
      notice.append(h('button', {type: 'button', text: 'Dismiss', onclick: () => notice.replaceChildren()}))
  }
  const refusal = error => {
    const field = error.field ? ` (${error.field})` : ''
    say(wordsFor(error.code) + field)
  }

  // ---------------------------------------------------------------- reading

  // One read at a time. A call that comes while one is out asks for one more after it.
  function refresh() {
    if (disposed) return Promise.resolve()
    if (loading) {
      again = true
      return loading
    }
    loading = (async () => {
      do {
        again = false
        let next = null,
          failed = null
        try {
          next = await call('agents.list', {})
        } catch (error) {
          failed = error
        }
        if (disposed) return
        // The computer does not answer: the portal's own record still knows the handles.
        if (!next && record && failed.code !== 'closed') {
          try {
            off = await record.state()
            failed = null
          } catch {}
          if (disposed) return
        }
        if (next) {
          data = next
          off = null
          lastRead = clock.now()
          draw()
          show(root)
        } else if (!failed) {
          lastRead = clock.now()
          drawOff()
          show(offRoot)
        } else if (skeleton) {
          skeleton.fail('Connected agents did not load. ' + wordsFor(failed.code), () => {
            skeleton = loadingShell(host, {label: 'Loading connected agents', kind: 'compact', document})
            refresh()
          })
        } else if (!off) status.textContent = 'Could not refresh. This is as last loaded.'
      } while (again)
    })().finally(() => {
      loading = null
      schedule()
    })
    return loading
  }

  function schedule() {
    wait?.abort()
    wait = null
    if (disposed || parked || !(data || off)) return
    const moving = off
      ? pendingOff().length > 0
      : data.rows.some(row => row.state !== 'ended' && (!row.reached || row.running > 0))
    if (!moving) return
    const mine = (wait = new AbortController())
    clock.sleep(POLL_MS, mine.signal).then(() => {
      if (mine.signal.aborted) return
      if (document.hidden || !shown().isConnected) schedule()
      else refresh()
    })
  }

  // ---------------------------------------------------------------- the computer is off

  // One entry for each handle that the record names, of every workspace of this owner.
  function offEntries() {
    const found = new Map()
    for (const {workspace, live = [], pending = [], applied = []} of off?.workspaces ?? []) {
      const entry = connection => {
        if (!found.has(connection))
          found.set(connection, {workspace, connection, door: null, pending: sent.has(connection), done: false})
        return found.get(connection)
      }
      for (const {connection, door} of live) entry(connection).door = door
      for (const {connection} of pending) entry(connection).pending = true
      for (const {connection} of applied) Object.assign(entry(connection), {pending: false, done: true})
    }
    return [...found.values()]
  }
  const pendingOff = () => offEntries().filter(entry => entry.pending)

  function drawOff() {
    offRoot.hidden = !main
    const entries = offEntries()
    offWords.textContent = entries.length ? 'Names are known only to your computer.' : ONLY_ON
    keyed(
      offList,
      offRows,
      entries,
      entry => entry.connection,
      entry => [
        h('p', {text: `${DOORS[entry.door] ?? 'An agent'} · ${entry.connection}`}),
        entry.done
          ? h('p', {text: 'Done'})
          : entry.pending
            ? h('p', {text: NOT_REACHED})
            : h(
                'div',
                {className: 'luma-agents-actions'},
                action('disconnect', 'Disconnect', () => disconnectOff(entry), `Disconnect ${entry.connection}`)
              )
      ]
    )
  }

  async function disconnectOff({workspace, connection}) {
    try {
      await record.disconnect(workspace, connection)
    } catch {
      if (disposed) return
      offRows.get(connection)?.node.append(h('p', {role: 'alert', text: 'That did not work. Try again.'}))
      return
    }
    if (disposed) return
    sent.add(connection)
    if (off) drawOff()
    offRows.get(connection)?.node.focus()
    await refresh()
  }

  // Rows by key: a row that stands keeps its node, so nothing jumps and the focus stays.
  function keyed(box, held, items, keyOf, content, signatureOf = JSON.stringify) {
    const seen = new Set()
    let at = box.firstChild
    for (const item of items) {
      const key = keyOf(item)
      seen.add(key)
      let one = held.get(key)
      if (!one) held.set(key, (one = {node: h('li', {className: 'luma-agents-row', tabIndex: -1}), signature: null}))
      const signature = signatureOf(item)
      if (one.signature !== signature) {
        one.signature = signature
        swap(one.node, content(item))
      }
      if (one.node === at) at = at.nextSibling
      else box.insertBefore(one.node, at)
    }
    for (const [key, one] of held)
      if (!seen.has(key)) {
        one.node.remove()
        held.delete(key)
      }
  }

  // ---------------------------------------------------------------- the list

  const action = (name, text, run, label) =>
    h('button', {type: 'button', text, 'data-action': name, 'aria-label': label, onclick: run})

  function draw() {
    // A request that waits or was refused is no connection yet.
    const mine = rowsOn(data, {machine, main})
    const open = row => row.state !== 'ended' && !row.asked
    const live = mine.filter(open)
    // Connections is one setting for every machine.
    const any = data.rows.some(open)
    // The app connects a program on this computer with nobody signed in. The portal does not.
    const canConnect = data.signedIn || SHELL.surface === 'app'
    status.textContent = !canConnect
      ? 'Sign in to your portal account to connect a program.'
      : !data.setting && live.length
        ? 'Connections is off. Turn it on to let these programs reach Luma.'
        : mine.length
          ? ''
          : 'No program is connected yet.'

    const buttons = []
    if (canConnect) buttons.push(action('connect', 'Connect an agent', () => openForm(null)))
    if (main && data.setting)
      buttons.push(action('off', 'Turn Connections off', () => act(null, 'agents.setting', {on: false})))
    else if (main && any)
      buttons.push(action('on', 'Turn Connections on', () => act(null, 'agents.setting', {on: true})))
    swap(toolbar, buttons)

    hint.textContent = SHELL.surface === 'portal' && live.some(row => !row.told) ? ONLY_ON : ''
    const machineOf = row => data.machines.find(one => one.id === row.machine.id)
    keyed(
      list,
      rows,
      mine,
      row => row.connection,
      row => rowContent(row, machineOf(row)),
      row => JSON.stringify([row, machineOf(row)?.union, data.sentences, data.setting])
    )
    drawHosted()
    drawEasy()
    drawAdd()
    openChosen()
  }

  function openChosen() {
    const row = chosen && data?.rows.find(one => one.connection === chosen)
    if (!row) return
    chosen = null
    openForm(null, row.label, row.machine.id)
  }

  // The one block of lines to copy: one program chosen, one button, one block of code. It is shut until opened.
  const add = {program: 'claude', target: '', open: false, note: ''}
  function drawAdd() {
    if (!data.add) {
      addBox.signature = null
      return addBox.replaceChildren()
    }
    // A connection with a line of its own, such as one of another computer, is named beside the program.
    const named = rowsOn(data, {machine, main}).filter(
      row => row.state !== 'ended' && row.lines && !(row.door === 'local' && AGENT_NAMES.includes(row.label))
    )
    if (!named.some(row => row.connection === add.target)) add.target = main ? '' : (named[0]?.connection ?? '')
    const signature = JSON.stringify([
      data.add,
      named.map(row => [row.connection, row.machine.name, row.lines]),
      add,
      main
    ])
    if (addBox.signature === signature) return
    addBox.signature = signature
    const lines = named.find(row => row.connection === add.target)?.lines ?? data.add
    const choose = (key, label, name, entries) => {
      const pick = h(
        'select',
        {'aria-label': label, 'data-action': name},
        ...entries.map(([value, text]) => h('option', {value, text, selected: value === add[key]}))
      )
      pick.value = add[key]
      pick.addEventListener('change', event => {
        event.stopPropagation?.()
        add[key] = pick.value
        drawAdd()
      })
      return h('label', {className: 'field'}, h('span', {text: label}), pick)
    }
    const code = h('pre', {text: lines[add.program], tabIndex: 0})
    const copy = action('copy', 'Copy', async () => {
      try {
        await view.navigator.clipboard.writeText(lines[add.program])
        say('Copied.')
      } catch {
        view.getSelection().selectAllChildren(code)
        say('Select the line and copy it.')
      }
    })
    // A paired machine's line carries the name of its connection, so there is none before the first.
    const none = !main && !named.length
    const node = h(
      'details',
      {'data-part': 'add', open: add.open, className: 'luma-agents-add'},
      h('summary', {text: 'Add Luma to a program'}),
      add.note && h('p', {role: 'alert', text: add.note}),
      none && h('p', {text: 'Connect an agent first. Its command then stands here.'}),
      !none &&
        named.length > 0 &&
        choose('target', 'For', 'add-target', [
          ...(main ? [['', 'This computer']] : []),
          ...named.map(row => [row.connection, `${row.label} on ${row.machine.name}`])
        ]),
      !none && choose('program', 'Program', 'add-program', Object.entries(LINE_NAMES)),
      !none && lines.note && h('p', {text: lines.note}),
      !none && code,
      !none && h('div', {className: 'luma-agents-actions'}, copy)
    )
    node.addEventListener('toggle', () => {
      add.open = node.open
    })
    const focused = addBox.contains(document.activeElement) && document.activeElement.getAttribute('data-action')
    addBox.replaceChildren(node)
    if (focused) addBox.querySelector(`[data-action="${focused}"]`)?.focus({preventScroll: true})
  }

  // One row for each program of this computer that has no connection. Only the Mac app can press it.
  function drawEasy() {
    const native = view.webkit?.messageHandlers?.lumaPress
    const held = name =>
      data.rows.some(row => row.state !== 'ended' && row.door === 'local' && SAME_PROGRAM[name].includes(row.label))
    const missing = main && SHELL.surface === 'app' && native ? (data.installed ?? []).filter(name => !held(name)) : []
    const signature = JSON.stringify(missing)
    if (easyBox.signature === signature) return
    easyBox.signature = signature
    swap(
      easyBox,
      missing.map(name =>
        h(
          'div',
          {className: 'luma-agents-row luma-agents-easy'},
          h('strong', {text: LINE_NAMES[name]}),
          action('install-' + name, 'Connect', () => install(name), `Connect ${LINE_NAMES[name]}`)
        )
      )
    )
  }

  // Where Luma could not add itself, the line to copy opens with one sentence.
  function fallback(name) {
    Object.assign(add, {program: name, target: '', open: true})
    add.note = `Luma could not add itself to ${LINE_NAMES[name]}. Copy this line instead.`
    say()
    drawAdd()
    addBox.querySelector('summary')?.focus()
  }

  async function install(name) {
    say()
    add.note = ''
    let value
    try {
      value = await call('agents.install', {program: name})
    } catch {
      if (!disposed) fallback(name)
      return
    }
    if (disposed) return
    await confirm(value, {done: `${LINE_NAMES[name]} is connected.`, onFail: () => fallback(name)})
  }

  // The hosted door is off until the owner turns it on.
  function drawHosted() {
    if (!main || !data.hosted) {
      hostedBox.signature = null
      return hostedBox.replaceChildren()
    }
    const signature = JSON.stringify([data.hosted, opened])
    if (hostedBox.signature === signature) return
    hostedBox.signature = signature
    const label = h('input', {type: 'text', maxLength: 32, 'aria-label': 'Label of the hosted agent'})
    swap(hostedBox, [
      h('h3', {text: 'Hosted agents'}),
      h('p', {
        text: data.hosted.on
          ? 'The hosted door is on. Open it for one agent at a time.'
          : 'The hosted door is off. No hosted agent can reach Luma.'
      }),
      opened && h('pre', {text: opened.address, tabIndex: 0}),
      opened && h('p', {text: 'Give this address to the agent. It works once, within ten minutes.'}),
      h(
        'div',
        {className: 'luma-agents-actions'},
        data.hosted.on && h('div', {className: 'field'}, label),
        data.hosted.on && action('hosted-open', 'Open', () => openHosted(label)),
        data.hosted.on
          ? action('hosted-off', 'Turn the hosted door off', () => act(null, 'agents.hosted', {on: false}))
          : action('hosted-on', 'Turn the hosted door on', () => act(null, 'agents.hosted', {on: true})),
        action('hosted-end', 'End all hosted connections', () => act(null, 'agents.hosted.end', {}))
      )
    ])
  }

  async function openHosted(labelBox) {
    const label = labelBox.value.trim()
    if (!LABEL.test(label)) {
      say('Name the agent with lower-case letters, digits and hyphens, at most 32.')
      return labelBox.focus()
    }
    say()
    let value
    try {
      value = await call('agents.hosted.open', {label})
    } catch (error) {
      if (!disposed) refusal(error)
      return
    }
    if (disposed) return
    await confirm(value, {
      done: 'The address is ready.',
      onDone: last => {
        opened = last.value ? {address: last.value.address, expires: last.value.expires} : null
      },
      toolbar: false
    })
    if (!disposed) hostedBox.querySelector('pre')?.focus()
  }

  // New content in a box. The focused button and an opened part stay so.
  function swap(box, children) {
    const active = box.contains(document.activeElement) ? document.activeElement : null
    const name = active?.getAttribute('data-action')
    const open = new Map(
      [...box.querySelectorAll('details[data-part]')].map(node => [node.getAttribute('data-part'), node.open])
    )
    box.replaceChildren(...children.filter(Boolean))
    for (const node of box.querySelectorAll('details[data-part]'))
      node.open = open.get(node.getAttribute('data-part')) ?? node.open
    if (!active || active === box) return
    const back = name && box.querySelector(`[data-action="${name}"]`)
    if (back) back.focus({preventScroll: true})
    else if (box.tabIndex === -1) box.focus({preventScroll: true})
  }

  function rowContent(row, machine) {
    const [state, next] = stateWords(row, data.setting)
    const live = row.state !== 'ended'
    const line = text => h('p', {text})
    const facts = [
      row.reported && line(`The agent calls itself ${row.reported}`),
      line(
        `${row.machine.name} · ${DOORS[row.door] ?? row.door}` +
          (row.route ? ` · last calls ${row.route === 'relay' ? 'through the relay' : 'direct'}` : '')
      ),
      h('p', {className: 'luma-agents-state'}, h('strong', {text: state}), ` · ${next}`),
      h('ul', {className: 'luma-agents-access'}, ...row.access.map(text => h('li', {text}))),
      ...(row.standing ?? []).map(grant =>
        line(`Without a press: ${grant.words}${grant.effect === 'ended' ? ' (ended)' : ''}`)
      ),
      row.away && live && line(`Stops after ${AWAY[row.away.after]} without the portal.`),
      machine?.union.length && line(`All connections of ${machine.name} together: ${machine.union.join('; ')}`),
      line(row.lastUse ? `Last used ${new Date(row.lastUse).toLocaleString()}` : 'Not used yet'),
      (row.waiting > 0 || row.running > 0) && line(`${row.running} running, ${row.waiting} waiting for you`),
      row.hits.length &&
        line(
          'Limits hit: ' +
            row.hits
              .map(hit => `${HITS[hit.code] ?? hit.code} ${hit.count}× at ${new Date(hit.hour).toLocaleString()}`)
              .join('; ')
        ),
      live &&
        row.tools !== 'current' &&
        line(
          (row.tools === 'old' ? 'The agent’s list of tools is old.' : 'The agent’s list of tools is not known.') +
            ' Reconnect or restart the agent.'
        ),
      row.newActions.length && live && line('New actions are available and off. Change access to accept them.'),
      ...(live ? data.sentences.map(line) : [])
    ]
    const about = `${row.label} on ${row.machine.name}`
    const buttons = []
    const allowIt = text =>
      action('allow', text, () => act(row, 'agents.allow', {connection: row.connection}), `${text}: ${about}`)
    if (live && row.asked) {
      if (SHELL.surface === 'app') {
        buttons.push(allowIt('Allow'))
        if (!row.asked.refused)
          buttons.push(
            action('refuse', 'No', () => act(row, 'agents.refuse', {connection: row.connection}), `No to ${about}`)
          )
      } else buttons.push(line(`Allow this in the Luma app on ${row.machine.name}`))
      buttons.push(
        action(
          'disconnect',
          'Remove',
          () => act(row, 'agents.disconnect', {connection: row.connection}),
          `Remove ${about}`
        )
      )
    } else if (live) {
      if (!row.all) buttons.push(allowIt('Allow everything'))
      buttons.push(action('change', 'Change access', () => openForm(row), `Change access of ${about}`))
      if (!holds(row, 'pause', 'owner') && row.state === 'active')
        buttons.push(
          action('pause', 'Pause', () => act(row, 'agents.pause', {connection: row.connection}), `Pause ${about}`)
        )
      // In the app, the owner's press also resumes a program on this computer after a sign-out.
      const pressLifts = SHELL.surface === 'app' && row.door === 'local'
      if (['paused', 'suspended', 'restored'].includes(row.state) && (row.code !== 'signed_out' || pressLifts))
        buttons.push(
          action('resume', 'Resume', () => act(row, 'agents.resume', {connection: row.connection}), `Resume ${about}`)
        )
      buttons.push(
        action(
          'disconnect',
          'Disconnect',
          () => act(row, 'agents.disconnect', {connection: row.connection}),
          `Disconnect ${about}`
        )
      )
    }
    return [
      h('h3', {text: row.label}),
      ...facts,
      buttons.length && h('div', {className: 'luma-agents-actions'}, ...buttons)
    ]
  }

  // ---------------------------------------------------------------- acting

  function showReports(value) {
    const reports = value.reports ?? (value.report ? [value.report] : [])
    say(...(reports.length ? reports.map(reportText) : ['Nothing was running.']))
  }

  // One action of a row or of the toolbar. It answers a report or the STATE of a confirmation.
  async function act(row, entry, input) {
    say()
    let value
    try {
      value = await call(entry, input)
    } catch (error) {
      if (disposed) return
      refusal(error)
      await refresh()
      if (row) focusRow(row.connection)
      return
    }
    if (disposed) return
    if (value.report || value.reports) {
      showReports(value)
      await refresh()
      if (row) focusRow(row.connection)
      else toolbar.querySelector('button')?.focus()
      return
    }
    await confirm(value, {
      done:
        entry === 'agents.allow'
          ? 'Allowed.'
          : entry === 'agents.resume'
            ? fresh => resumed(row.connection, fresh)
            : entry === 'agents.hosted'
              ? 'The hosted door is on.'
              : 'Connections is on.',
      row: row?.connection
    })
  }

  // A resume leaves a hold that is not its own, such as the owner's pause beside a backup's. So the row is read.
  function resumed(connection, fresh) {
    const now = data.rows.find(one => one.connection === connection)
    if (!fresh || !now) return 'Confirmed. The list shows where it stands.'
    return now.state === 'active' ? 'Resumed.' : `Confirmed. It still says: ${stateWords(now, data.setting)[0]}.`
  }

  // Where the focus goes when a confirmation ends without success. With no row it goes to the open form's button, and
  // only where the focus was on the confirmation or was already lost.
  function focusAfter(row) {
    if (row) return focusRow(row)
    const active = document.activeElement
    if (active && active !== document.body && !jobBox.contains(active) && active.isConnected) return
    ;(formBox.querySelector('button[type=submit]') ?? toolbar.querySelector('button'))?.focus()
  }

  // The proofs of one confirmation. A second one takes the place of the first.
  async function confirm(first, {done, row, onDone, onFail, toolbar: toToolbar = !onDone}) {
    job?.abort()
    const mine = (job = new AbortController())
    const native = view.webkit?.messageHandlers?.lumaPress
    let drawn = null
    const show = state => {
      if (mine.signal.aborted || disposed || state.state !== 'open') return
      const signature = JSON.stringify([state.waits, state.approve])
      if (signature === drawn) return
      drawn = signature
      const parts = []
      if (state.waits.includes('os')) parts.push(h('p', {text: 'Confirm with macOS on this computer.'}))
      if (state.waits.includes('challenge') && state.approve) {
        const {code, url} = state.approve
        const link =
          SHELL.surface === 'app'
            ? h('a', {
                href: '#',
                text: 'Approve in your browser',
                'data-action': 'approve',
                onclick: async event => {
                  event.preventDefault()
                  const reply = await native?.postMessage({approve: state.id}).catch(() => null)
                  if (reply?.outcome !== 'sent') say('The link could not be opened. Press Cancel and try again.')
                }
              })
            : h('a', {
                href: url,
                target: '_blank',
                rel: 'noopener',
                text: 'Approve in your browser',
                'data-action': 'approve'
              })
        parts.push(
          h('p', {}, 'Code ', h('strong', {text: code}), '. Check that the page shows the same code.'),
          h('p', {}, link)
        )
      }
      parts.push(
        h('p', {text: 'Waiting for your confirmation…'}),
        h('button', {
          type: 'button',
          text: 'Cancel',
          'data-action': 'cancel',
          onclick: () => {
            mine.abort()
            job = null
            formBusy(false)
            focusAfter(row)
            jobBox.replaceChildren()
            say(WORDS.cancelled)
          }
        })
      )
      swap(jobBox, parts)
    }
    formBusy(true)
    show(first)
    let last
    try {
      last = await proofFlow({client: SHELL.engine, surface: SHELL.surface, clock}).run(first, {
        on: show,
        signal: mine.signal
      })
    } catch (error) {
      if (mine.signal.aborted || disposed) return
      job = null
      formBusy(false)
      if (!row) focusAfter(row)
      jobBox.replaceChildren()
      refusal(error)
      return
    }
    if (mine.signal.aborted || disposed) return
    job = null
    formBusy(false)
    if (last.state === 'done') {
      jobBox.replaceChildren()
      onDone?.(last)
      const asked = clock.now()
      await refresh()
      if (disposed) return
      say(typeof done === 'function' ? done(lastRead >= asked) : done)
      if (row) focusRow(row)
      // A new connection's row is focused by the form. Turning Connections on has no row and no form.
      else if (toToolbar) toolbar.querySelector('button')?.focus()
    } else {
      if (!row) focusAfter(row)
      jobBox.replaceChildren()
      say(OUTCOMES[last.outcome] ?? wordsFor(last.code ?? last.state))
      await refresh()
      if (row) focusRow(row)
      if (last.code === 'program_failed') onFail?.()
    }
  }

  // ---------------------------------------------------------------- without a press

  // One change of the open form that is no Save: it answers a report at once or the STATE of a confirmation.
  async function formAct(row, entry, input, done) {
    say()
    formBusy(true)
    let value
    try {
      value = await call(entry, {connection: row.connection, revision: row.revision, ...input})
    } catch (error) {
      if (disposed) return
      formBusy(false)
      refusal(error)
      if (error.code === 'stale_revision') await refresh()
      return
    }
    if (disposed) return
    const shut = () => {
      if (form?.connection !== row.connection) return
      form = null
      formBox.replaceChildren()
    }
    if (value.report) {
      shut()
      showReports(value)
      await refresh()
      return focusRow(row.connection)
    }
    await confirm(value, {done, row: row.connection, onDone: shut})
  }

  // What a standing grant of one name covers, from its own fields. null with the problem said.
  function standingFields(name, problem) {
    const no = text => {
      problem.textContent = text
      return null
    }
    if (name === 'own_note_save')
      return {nodes: [h('p', {text: 'It ends for a note when you share or edit that note.'})], covers: () => ({})}
    if (name === 'web_address') {
      const hostBox = h('input', {type: 'text', autocomplete: 'off', autocapitalize: 'none', 'aria-label': 'Host name'})
      return {
        nodes: [h('div', {className: 'field'}, hostBox), h('p', {text: 'No end date. Take it back here at any time.'})],
        covers() {
          const named = hostBox.value.trim().toLowerCase()
          return /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(named)
            ? {host: named}
            : no('Name one full host, such as example.com.')
        }
      }
    }
    if (name === 'device_action') {
      const machineBox = h(
        'select',
        {'aria-label': 'Machine'},
        ...data.machines.map(one => h('option', {value: one.id, text: one.name}))
      )
      const ticks = Object.entries(DEVICE_ACTIONS).map(([kind, text]) => {
        const box = h('input', {type: 'checkbox'})
        return {kind, box, node: h('label', {className: 'check'}, box, h('span', {text}))}
      })
      const appsBox = h('input', {type: 'text', autocomplete: 'off', 'aria-label': 'App IDs, with commas between'})
      const untilBox = h('input', {
        type: 'date',
        'aria-label': 'End date',
        min: day(clock.now() + DAY_MS),
        max: day(clock.now() + 365 * DAY_MS)
      })
      return {
        nodes: [
          h('div', {className: 'field'}, machineBox),
          ...ticks.map(tick => tick.node),
          h('div', {className: 'field'}, appsBox),
          h('label', {className: 'field'}, h('span', {text: 'Ends on'}), untilBox)
        ],
        covers() {
          const actions = ticks.filter(tick => tick.box.checked).map(tick => tick.kind)
          const apps = appsBox.value
            .split(',')
            .map(text => text.trim())
            .filter(Boolean)
          const until = Date.parse(untilBox.value + 'T00:00:00Z')
          const machine = machineBox.value || data.machines[0]?.id
          if (!machine || !actions.length) return no('Choose a machine and at least one action.')
          if (actions.includes('launch') !== apps.length > 0)
            return no('Name the apps to open, and only with “Open named apps”.')
          if (!(until > clock.now() && until <= clock.now() + 366 * DAY_MS))
            return no('Choose an end date within a year.')
          return {machine, actions, ...(apps.length ? {apps} : {}), until}
        }
      }
    }
    // A workflow as it stands now. The hub fills in the digest of that revision.
    const pick = h('select', {'aria-label': 'Workflow'})
    const free = h('input', {type: 'checkbox'})
    const note = h('p', {text: 'Loading…'})
    const found = new Map()
    search('automation', null).then(
      got => {
        for (const hit of got.hits) {
          found.set(hit.reference.id, hit)
          pick.append(h('option', {value: hit.reference.id, text: hit.title ?? hit.reference.id}))
        }
        note.textContent = found.size
          ? 'It holds for this revision alone. A changed workflow needs a new yes.'
          : NOTHING
      },
      () => {
        note.textContent = NOTHING
      }
    )
    return {
      nodes: [
        h('div', {className: 'field'}, pick),
        h('label', {className: 'check'}, free, h('span', {text: 'It may start with free text'})),
        note
      ],
      covers() {
        const hit = found.get(pick.value) ?? (found.size === 1 ? [...found.values()][0] : null)
        if (!hit) return no('Choose a workflow.')
        const {id, revision} = hit.reference
        return {kind: 'workflow', id, revision, freeText: free.checked}
      }
    }
  }

  // Nothing is ticked and nothing is recommended.
  function standingPart(row) {
    const all = data.standings ?? []
    if (!all.length || row.door === 'hosted') return null
    const problem = h('p', {className: 'luma-agents-problem', role: 'alert'})
    return h(
      'fieldset',
      {},
      h('legend', {text: 'Without a press'}),
      h('p', {
        text: 'Each of these is given singly. Every program of this user that can use this label can use it too.'
      }),
      data.check && h('p', {text: data.check}),
      h(
        'ul',
        {},
        ...(row.standing ?? []).map(grant =>
          h(
            'li',
            {},
            h('p', {text: grant.words}),
            h('p', {
              text: grant.effect === 'ended' ? 'Ended' : grant.until ? `Ends on ${day(grant.until)}` : 'No end date'
            }),
            h('button', {
              type: 'button',
              text: 'Take back',
              'data-hold': '',
              'data-action': `unstand-${grant.id}`,
              'aria-label': `Take back: ${grant.words}`,
              onclick: () => formAct(row, 'agents.unstand', {grant: grant.id})
            })
          )
        ),
        ...all.map(one => {
          // Which AI and which model are known on a request: its card gives this one.
          if (one.name === 'reasoning_start')
            return h('li', {}, h('p', {text: `${one.words}: press Always allow on its request.`}))
          const fields = standingFields(one.name, problem)
          return h(
            'li',
            {},
            h('p', {}, h('strong', {text: one.words})),
            ...fields.nodes,
            h('button', {
              type: 'button',
              text: 'Allow without a press',
              'data-hold': '',
              'data-action': `stand-${one.name}`,
              'aria-label': `Allow without a press: ${one.words}`,
              onclick: () => {
                problem.textContent = ''
                const covers = fields.covers()
                if (covers) formAct(row, 'agents.stand', {name: one.name, covers}, 'Allowed without a press.')
              }
            })
          )
        }),
        h('li', {}, h('p', {text: 'Run a task with a provider on one machine: press Always allow on its request.'}))
      ),
      problem
    )
  }

  // Off at first without the portal. A shorter time only takes away, so it counts at once.
  function awayPart(row) {
    if (data.portal !== true || row.door === 'hosted') return null
    const now = row.away?.after ?? null
    const pick = h(
      'select',
      {'data-action': 'away', 'aria-label': 'Stop without the portal'},
      h('option', {value: '', text: 'Never', selected: now === null}),
      ...Object.entries(AWAY).map(([after, text]) => h('option', {value: after, text, selected: Number(after) === now}))
    )
    pick.value = now === null ? '' : String(now)
    pick.addEventListener('change', event => {
      event.stopPropagation?.()
      const after = pick.value ? Number(pick.value) : null
      if (after !== now) formAct(row, 'agents.away', {after}, 'Saved.')
    })
    return h(
      'fieldset',
      {},
      h('legend', {text: 'Stop without the portal'}),
      h('p', {
        text: 'Luma pauses this agent when it had no contact with the portal for this long. A shorter time counts at once.'
      }),
      pick
    )
  }

  // ---------------------------------------------------------------- the form

  function formBusy(busy) {
    for (const button of formBox.querySelectorAll('button[type=submit],button[data-hold]')) button.disabled = busy
  }

  function closeForm() {
    const row = form?.connection
    form = null
    formBox.replaceChildren()
    if (row) focusRow(row)
    else toolbar.querySelector('[data-action=connect]')?.focus()
  }

  // The things that one kind of need can name, as [{key, value, text}].
  const sources = {
    targets: () =>
      Promise.resolve({items: data.machines.map(one => ({key: one.id, value: one.id, text: one.name})), more: null}),
    providers: async () => {
      const providers = await call('providers.list', {})
      return {
        items: providers.machines.flatMap(machine =>
          machine.providers.map(one => ({
            key: `${machine.id}/${one.provider}`,
            value: {machine: machine.id, provider: one.provider},
            text: `${one.label} on ${machine.name}`
          }))
        ),
        more: null
      }
    },
    universes: cursor => search('universe', cursor),
    automations: cursor => search('automation', cursor)
  }
  async function search(kind, cursor) {
    const got = await call('references.search', {query: '', kinds: [kind], cursor})
    return {
      items: got.items.map(hit => ({
        key: hit.reference.id,
        value: hit.reference.id,
        text: hit.title ?? hit.reference.id
      })),
      hits: got.items,
      more: got.cursor ?? null
    }
  }

  // What the stored grant names, so that it stays ticked also where the list does not hold it.
  function storedItems(field, grant) {
    const named = grant?.[field]
    if (!Array.isArray(named)) return []
    return named.map(value => {
      if (field === 'providers') {
        const machine = data.machines.find(one => one.id === value.machine)?.name ?? value.machine
        return {key: `${value.machine}/${value.provider}`, value, text: `${value.provider} on ${machine}`}
      }
      const text =
        field === 'targets'
          ? (data.machines.find(one => one.id === value)?.name ?? value)
          : field === 'automations'
            ? `Workflow as granted (${value.replace('sha256:', '').slice(0, 8)})`
            : value
      return {key: value, value, text}
    })
  }

  function openForm(row, label = '', onto = null) {
    say()
    const prefix = `luma-agents-${++ids}`
    const machineBox = h(
      'select',
      {id: `${prefix}-machine`},
      ...data.machines.map(one =>
        h('option', {
          value: one.id,
          text: one.name,
          selected: onto ? one.id === onto : main ? one.here : one.id === machine
        })
      )
    )
    const labelBox = h('input', {
      id: `${prefix}-label`,
      type: 'text',
      maxLength: 32,
      autocomplete: 'off',
      autocapitalize: 'none',
      required: true
    })
    labelBox.spellcheck = false
    labelBox.value = label
    const kind = h(
      'select',
      {id: `${prefix}-agent`, 'data-action': 'agent'},
      ...Object.entries({...LINE_NAMES, other: 'Other'}).map(([value, text]) => h('option', {value, text}))
    )
    kind.value = AGENT_NAMES.includes(label) ? label : label ? 'other' : 'claude'
    if (kind.value !== 'other') labelBox.value = kind.value
    const named = h('label', {className: 'field'}, h('span', {text: 'Name'}), labelBox)
    named.hidden = kind.value !== 'other'
    kind.addEventListener('change', () => {
      named.hidden = kind.value !== 'other'
      labelBox.value = named.hidden ? kind.value : ''
      if (!named.hidden) labelBox.focus()
    })
    const card = h('dl', {className: 'luma-agents-card'})
    const problem = h('p', {className: 'luma-agents-problem', role: 'alert'})
    const accept = row?.newActions.length ? h('input', {type: 'checkbox'}) : null

    const scopes = data.offers.map(offer => {
      const grant = row?.scopes.find(one => one.scope === offer.scope)
      const box = h('input', {type: 'checkbox', checked: Boolean(grant) || Boolean(row?.all)})
      const entry = {offer, grant, box, chosen: new Map(), node: null}
      const field = NEEDS_FIELD.includes(offer.needs) ? offer.needs : null
      const items = h('div', {className: 'luma-agents-items'})
      entry.node = h(
        'li',
        {},
        h(
          'label',
          {className: 'check'},
          box,
          h('span', {text: offer.words + (offer.recommended ? ' (recommended)' : '')})
        ),
        items
      )
      if (field) fill(entry, field, items)
      return entry
    })

    // What a new action widens: its words under the name of its scope. status has no offer of its own.
    const byScope = new Map()
    for (const item of row?.newActions ?? []) byScope.set(item.scope, [...(byScope.get(item.scope) ?? []), item])
    const newGroups = [...byScope].map(([scope, found]) => ({
      scope,
      node: h(
        'div',
        {},
        h('p', {}, h('strong', {text: data.offers.find(offer => offer.scope === scope)?.words ?? STATUS_WORDS})),
        h('ul', {}, ...found.map(item => h('li', {text: item.words})))
      )
    }))

    // The list of one scope with a need. It cannot be ticked while there is nothing to choose.
    function fill(entry, field, items) {
      const note = h('p', {text: 'Loading…'})
      const choices = h('div')
      const shown = new Set()
      const add = item => {
        if (shown.has(item.key)) return
        shown.add(item.key)
        const stored = Boolean(row?.all) || storedItems(field, entry.grant).some(one => one.key === item.key)
        const tick = h('input', {
          type: 'checkbox',
          checked: stored,
          onchange: () => {
            if (tick.checked) {
              entry.chosen.set(item.key, item.value)
              entry.box.checked = true
            } else entry.chosen.delete(item.key)
            preview()
          }
        })
        const label = h('label', {className: 'check'}, tick, h('span', {text: item.text}))
        label.itemText = item.text
        label.itemKey = item.key
        choices.append(label)
        if (stored) entry.chosen.set(item.key, item.value)
      }
      const load = async cursor => {
        note.replaceChildren('Loading…')
        let got
        try {
          got = await sources[field](cursor)
        } catch (error) {
          if (error.code === 'not_found') got = {items: [], more: null}
          else {
            note.replaceChildren(
              `This list did not load. ${wordsFor(error.code)} `,
              h('button', {type: 'button', text: 'Try again', onclick: () => load(cursor)})
            )
            return
          }
        }
        got.items.forEach(add)
        // Only once all is read can a stored item be told from one of a later page.
        if (!got.more) storedItems(field, entry.grant).forEach(add)
        note.replaceChildren()
        if (got.more) note.append(h('button', {type: 'button', text: 'Show more', onclick: () => load(got.more)}))
        else if (!shown.size) {
          note.textContent = NOTHING
          entry.box.checked = false
          entry.box.disabled = true
        }
        preview()
      }
      // What is stored counts at once, so that a save before the list is in takes nothing away.
      for (const item of storedItems(field, entry.grant)) entry.chosen.set(item.key, item.value)
      items.append(choices, note)
      load(null)
    }

    const ticked = () => scopes.filter(entry => entry.box.checked)
    function namesOf(entry) {
      if (!entry.chosen.size) return []
      const texts = new Map(storedItems(entry.offer.needs, entry.grant).map(item => [item.key, item.text]))
      for (const label of entry.node.querySelectorAll('.luma-agents-items label'))
        texts.set(label.itemKey, label.itemText)
      return [...entry.chosen.keys()].map(key => texts.get(key) ?? key)
    }

    // What the person is about to confirm, with every fixed sentence of the card.
    function preview() {
      for (const group of newGroups)
        group.node.hidden = group.scope !== 'status' && !ticked().some(entry => entry.offer.scope === group.scope)
      const machineId = row ? row.machine.id : machineBox.value
      const machine = data.machines.find(one => one.id === machineId)
      const access = ticked().map(entry => {
        const names = namesOf(entry)
        return names.length ? `${entry.offer.words}: ${names.join(', ')}` : entry.offer.words
      })
      const others = data.rows.filter(
        other => other.connection !== row?.connection && other.machine.id === machineId && other.state === 'active'
      )
      const lines = [
        ['Label', row ? row.label : labelBox.value.trim() || 'Not named yet'],
        ['Machine', row ? row.machine.name : (machine?.name ?? '')],
        ['Door', DOORS[row?.door ?? (machine?.here === false ? 'paired' : 'local')]],
        ...(access.length ? access : ['Only checking and stopping its own requests']).map(text => ['Access', text]),
        ['Limits', 'Luma’s limits for a connection. The confirmation lists each one.'],
        others.length && [
          'Together',
          `Other connections of this computer can already: ${[...new Set(others.flatMap(other => other.access))].join(
            '; '
          )}`
        ],
        ['Who can use it', EVERY_PROGRAM],
        ['What it reads', OWN_PROVIDER],
        ['Without Luma', OWN_NETWORK],
        ticked().some(entry => entry.offer.scope === 'tasks:run') && ['Shell', SHELL_WARNING],
        ...data.sentences.map(text => ['Note', text])
      ].filter(Boolean)
      card.replaceChildren(...lines.flatMap(([name, text]) => [h('dt', {text: name}), h('dd', {text})]))
    }

    function grants() {
      const none = {targets: 'none', providers: 'none', universes: 'none', automations: 'none'}
      const taken = accept?.checked
      const found = ticked().map(entry => {
        const field = NEEDS_FIELD.includes(entry.offer.needs) ? entry.offer.needs : null
        return {
          scope: entry.offer.scope,
          ...none,
          ...(field ? {[field]: [...entry.chosen.values()]} : {}),
          ...(taken && entry.grant ? {accept: true} : {})
        }
      })
      // status is held always and has no tick of its own, so an accepted new action of it goes with this one.
      if (taken) found.push({scope: 'status', ...none, accept: true})
      return found
    }

    async function submit(event) {
      event.preventDefault()
      problem.textContent = ''
      const label = row ? row.label : labelBox.value.trim()
      if (!LABEL.test(label)) {
        problem.textContent =
          'Name the agent with lower-case letters, digits and hyphens, at most 32, not starting with a hyphen.'
        labelBox.focus()
        return
      }
      const empty = ticked().find(entry => NEEDS_FIELD.includes(entry.offer.needs) && !entry.chosen.size)
      if (empty) {
        problem.textContent = `Choose at least one item for “${empty.offer.words}”, or untick it.`
        empty.box.focus()
        return
      }
      say()
      formBusy(true)
      const input = row
        ? {connection: row.connection, revision: row.revision, scopes: grants(), limits: row.limits}
        : {machine: machineBox.value, label, scopes: grants(), limits: null}
      let value
      try {
        value = await call(row ? 'agents.change' : 'agents.connect', input)
      } catch (error) {
        if (disposed) return
        formBusy(false)
        refusal(error)
        if (row && error.code === 'stale_revision') {
          await refresh()
          const now = data.rows.find(one => one.connection === row.connection)
          if (now && form?.node === node) {
            openForm(now)
            refusal(error)
          }
        }
        return
      }
      if (disposed) return
      if (value.report) {
        formBusy(false)
        closeForm()
        showReports(value)
        await refresh()
        if (row) focusRow(row.connection)
        return
      }
      const before = new Set(data.rows.map(one => one.connection))
      await confirm(value, {
        done: row ? 'Access changed.' : 'Connected. Add Luma to your program with a line to copy below.',
        row: row?.connection,
        onDone: () => {
          if (form?.node === node) {
            form = null
            formBox.replaceChildren()
          }
        }
      })
      if (!row && !disposed) {
        const added = data.rows.find(one => !before.has(one.connection))
        if (added?.lines) {
          // Its own line is the one to copy now.
          const program = AGENT_NAMES.includes(added.label) ? added.label : 'other'
          Object.assign(add, {target: added.connection, program, open: true, note: ''})
          drawAdd()
        }
        if (added) focusRow(added.connection)
      }
    }

    const actions = h(
      'div',
      {className: 'luma-agents-actions'},
      h('button', {type: 'submit', text: row ? 'Save access' : 'Connect'}),
      !row && h('button', {type: 'button', text: 'Close', onclick: closeForm})
    )
    const ticks = [
      h('fieldset', {}, h('legend', {text: 'Access'}), h('ul', {}, ...scopes.map(entry => entry.node))),
      accept &&
        h(
          'fieldset',
          {},
          h('legend', {text: 'New actions'}),
          h('label', {className: 'check'}, accept, h('span', {text: 'Accept the new actions listed here'})),
          ...newGroups.map(group => group.node)
        ),
      h('h4', {text: 'What you are confirming'}),
      card,
      problem,
      actions
    ]
    // Allow everything is the one main button. The ticks are behind Choose…, as the connection has them today.
    const everything =
      row &&
      (row.all
        ? h('p', {text: 'It may do everything you can.'})
        : h('button', {
            type: 'button',
            className: 'btn primary',
            text: 'Allow everything',
            'data-action': 'allow-all',
            onclick: () => {
              const connection = row.connection
              closeForm()
              act(row, 'agents.allow', {connection})
            }
          }))

    const node = h(
      'form',
      {
        className: 'luma-agents-form',
        noValidate: true,
        onsubmit: submit,
        onkeydown: event => {
          if (event.key === 'Escape' && !job) {
            event.preventDefault()
            closeForm()
          }
        }
      },
      h('h3', {text: row ? `Change access of ${row.label}` : 'Connect an agent'}),
      row ? null : h('label', {className: 'field'}, h('span', {text: 'Machine'}), machineBox),
      row ? null : h('label', {className: 'field'}, h('span', {text: 'Agent'}), kind),
      row ? null : named,
      ...(row
        ? [
            everything,
            h('details', {'data-part': 'choose'}, h('summary', {text: 'Choose…'}), ...ticks.filter(Boolean)),
            h(
              'div',
              {className: 'luma-agents-actions'},
              h('button', {type: 'button', text: 'Close', onclick: closeForm})
            )
          ]
        : ticks),
      row && standingPart(row),
      row && awayPart(row)
    )
    node.addEventListener('input', preview)
    node.addEventListener('change', preview)
    form = {node, connection: row?.connection ?? null}
    formBox.replaceChildren(node)
    preview()
    if (row) node.querySelector('button')?.focus()
    else kind.focus()
  }

  let skeleton = loadingShell(host, {label: 'Loading connected agents', kind: 'compact', document})
  const showChosen = () => {
    openChosen()
    refresh()
  }
  pages.add(showChosen)
  refresh()

  return {
    update(_state, next) {
      parked = false
      if (next?.machine !== undefined && next.machine !== machine) {
        machine = next.machine
        main = next.main ?? true
        form = null
        formBox.replaceChildren()
        say()
        if (off) drawOff()
        else if (data) draw()
      }
      refocus()
      if (clock.now() - lastRead > FRESH_MS) refresh()
      else schedule()
    },
    park() {
      parked = true
      wait?.abort()
    },
    dispose() {
      disposed = true
      pages.delete(showChosen)
      job?.abort()
      wait?.abort()
      document.removeEventListener('pointerdown', outside, true)
      skeleton?.cancel()
      root.remove()
      offRoot.remove()
    }
  }
}

// ---------------------------------------------------------------- the band

const bands = new WeakMap()

export function news(SHELL, items) {
  const document = globalThis.document
  const h = maker(document)
  style(document)
  let band = bands.get(document)
  if (!band?.isConnected) {
    band = h('aside', {className: 'luma-agents-band', 'aria-label': 'Connected agents news'})
    bands.set(document, band)
    document.body.append(band)
  }
  const scope = SHELL.scope()
  const lines = items.map(({connection, label, what}) => {
    const text = h('span', {role: 'status', text: `${what === 'new' ? 'New connection' : 'Access changed'}: ${label}`})
    const close = () => {
      line.remove()
      if (!band.childNodes.length) band.remove()
    }
    const keep = h('button', {type: 'button', text: 'Keep', onclick: close})
    const disconnect = h('button', {
      type: 'button',
      text: 'Disconnect',
      'aria-label': `Disconnect ${label}`,
      onclick: async () => {
        // Another account is signed in by now: nothing of the one before is shown or touched.
        if (SHELL.scope() !== scope || !SHELL.engine) return close()
        disconnect.disabled = true
        try {
          const {report} = await SHELL.engine.call('agents.disconnect', {connection})
          text.textContent = reportText(report)
          disconnect.remove()
          keep.textContent = 'Close'
          keep.focus()
        } catch (error) {
          disconnect.disabled = false
          text.textContent = `${label} is still connected. ${wordsFor(error.code)}`
        }
      }
    })
    const line = h('div', {}, text, disconnect, keep)
    band.append(line)
    return line
  })
  return () => {
    lines.forEach(line => line.remove())
    if (!band.childNodes.length) band.remove()
  }
}
