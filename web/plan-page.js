// @ts-check
// The page of goals and schedules of the new shell (Contract 5.18). The same file runs in the app and in the portal,
// once for each of the two routes. It reads through the door of Contract 5.18, 7 and saves with start and the action.
import icons from './icons.js'
import {loadingShell, sheets} from './loading-shell.js'
import {firstOf, followUniverse, inUniverse, otherName, sendable} from './universe-now.js'
import {moveItem, openTransfer, words} from './universe-move.js'
import {scoped} from './provider-settings.js'
import {chip as referenceChip, picker as referencePicker} from './reference-card.js'
import {requestCard} from './request-card.js'
import {calendar, occurrences, wallTime} from './schedule-time.js'
import {libraryBlank, libraryHeader, rowMenu} from './sidebar.js'
import {createList} from './list-window.js'

const PAGE = 50
const HOLDS = {
  restored: 'Luma was restored from a backup',
  connection_ended: 'The connection that drafted it has ended.',
  connection_paused: 'The connection that drafted it was paused.',
  machine_removed: 'A machine that it names was removed.',
  automation_changed: 'Its workflow changed since you looked at it.',
  automation_deleted: 'Its workflow was deleted.',
  consent: 'What it can use has changed since you said yes.'
}
const CODES = {
  stale_revision: 'It changed in the meantime. Look at it again.',
  limit_reached: 'Something of it is still running, or a limit is reached.',
  invalid_input: 'Luma could not take that.',
  unsupported: 'That is not available here.',
  removed_step: 'It uses a step that Luma no longer has.',
  not_found: 'It is no longer there.',
  not_owner: 'Only the owner can do that.',
  budget_reached: 'Nothing is left of its budget.',
  coordinator_offline: 'Luma is not reachable right now.',
  closed: 'Luma is not reachable right now.'
}
const HISTORY = {ran: 'Ran', skipped: 'Skipped', missed: 'Missed', refused: 'Refused'}
const RUNS = {
  running: 'In progress',
  waiting: 'Waits for you',
  done: 'Ready to review',
  failed: 'Failed',
  blocked: 'Needs help',
  stopped: 'Stopped'
}
const GOALS = {planned: 'Draft', stopped: 'Stopped', accepted: 'Complete', cancelled: 'Cancelled'}
const CADENCES = [
  ['once', 'Once'],
  ['interval', 'Every few minutes'],
  ['daily', 'Every day'],
  ['weekdays', 'Weekdays'],
  ['weekly', 'Every week']
]
// The order of the choice of repeats in the form.
const REPEATS = [...CADENCES.filter(([id]) => id !== 'interval'), ['interval', 'At an interval']]
const INFO = 'Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs.'
const glyph = name =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
const LEVELS = {
  saved: 'Chosen for this one.',
  feature: 'Follows the choice for ',
  role: 'Follows the Planner.',
  machineOverride: 'Follows the choice of its machine.'
}
const TOKENS = 'Checked before each attempt. One attempt can go over it.'
const UNCOUNTED = 'A call whose provider reported no figure is not counted: that figure is missing.'
const wordsOf = code => CODES[code] ?? 'That did not work.'
// The kinds that a goal and a schedule hold.
const KINDS = ['note', 'draft', 'media', 'universe-entry', 'automation', 'chat', 'file']
const MOST_REFERENCES = 16
// A stored reference has a kind, an ID and maybe a revision. The chip and its preview take the whole form.
const full = stored => ({
  v: 1,
  kind: stored.kind,
  workspace: stored.workspace ?? null,
  id: stored.id,
  universe: stored.universe ?? null,
  revision: stored.revision ?? null,
  sub: stored.sub ?? null,
  label: stored.label ?? null
})
const slim = ({kind, id, revision}) => (Number.isSafeInteger(revision) ? {kind, id, revision} : {kind, id})

/**
 * @param {{route?: 'goals' | 'schedules', drawn?: boolean, uuid?: () => string, backup?: () => string | null,
 *   locale?: string | string[], zone?: string, clock?: any}} [options] drawn is the switch DRAWN (Contract 5.18,
 *   9). backup gives the date of the backup where the door has told none. zone is the time zone for a date that
 *   belongs to no schedule, the person's own where it is left out.
 */
export async function load(options = {}) {
  return {mount: (host, shell, seed) => mount(host, shell, options, seed), styles}
}

const styles = ['/plan-page.css']

/** @param {any} host @param {any} shell @param {any} options @param {any} [seed] */
function mount(host, shell, options, seed) {
  const {
    route = 'schedules',
    drawn = false,
    uuid = () => globalThis.crypto.randomUUID(),
    backup = () => null,
    locale = [],
    zone: ownZone,
    clock,
    picker: makePicker = referencePicker,
    chip = referenceChip
  } = options
  const goals = route === 'goals'
  const one = goals ? 'goal' : 'schedule'
  const document = host.ownerDocument
  void sheets(document, styles)

  /** @returns {any} */
  const node = (tag, className, text) => {
    const made = document.createElement(tag)
    if (className) made.className = className
    if (text != null) made.textContent = text
    return made
  }
  const root = node('div', 'plan-page')
  const status = node('p', 'pp-status')
  status.setAttribute('role', 'status')
  const body = node('div', 'pp-body')
  // The rows stand in the one bounded list: only those in view, the focused one among them, are in the page.
  const shelf = node('div', 'pp-list')
  const head = libraryHeader(route, null, document)
  const info = node('p', 'library-info')
  info.hidden = true
  root.append(head, info, status, body, shelf)

  let disposed = false,
    parked = false,
    busy = false,
    place = null
  /** @type {any[]} */
  let items = []
  /** @type {any} */
  let form = null
  /** @type {{id: string, what: 'activate' | 'remove' | 'skip', slot?: string, following?: string} | null} */
  let asking = null
  const opened = new Set()
  /** @type {string | null} the row that a link opened: it is shown also where another Universe is chosen */
  let linked = null
  const chosen = () => shell.universe?.id() ?? null
  // The label names the Universe of the open form or of the row that a link opened.
  let told = /** @type {string | null} */ (null)
  function tell(universe) {
    if (universe === told) return
    told = universe
    shell.universe?.show(universe)
  }
  // The open form, else the row that a link opened. One that names no Universe is the first one's.
  function nameOpen() {
    const open = parked ? null : (form ?? items.find(item => item.id === linked))
    tell(open ? (open.universe ?? firstOf(shell)) : null)
  }
  // What waits for the person shows whichever Universe is chosen.
  const waitsHere = item => !!item.hold || !!item.waits || item.state?.attempts?.at(-1)?.state === 'waiting'
  const listed = item =>
    item.kept || waitsHere(item) || item.id === linked || asking?.id === item.id || inUniverse(chosen(), item)
  // The row whose "…" menu is open.
  let menu = null
  // What an open row asked for: its next slots, the card it waits on and the level of its provider.
  const details = new Map()
  // A picker and a card keep their nodes from one draw to the next.
  const pickers = new Map(),
    cards = new Map()
  let built = new Map()
  // The dialog of the shell that holds the form or a question, while one is open.
  /** @type {any} */
  let sheet = null

  const say = text => {
    status.textContent = text
  }
  const ask = (entry, input) => {
    const client = shell.engine
    return client ? client.call(entry, input) : Promise.reject(Object.assign(Error('closed'), {code: 'closed'}))
  }
  function keyed(made, key) {
    made.dataset.key = key
    built.set(key, made)
    return made
  }
  /** @param {string} key @param {string | null} text @param {() => unknown} press @param {string} [className]
   *  @param {string | null} [icon] */
  function button(key, text, press, className = 'btn', icon = null) {
    const made = keyed(node('button', className, icon ? null : text), key)
    if (icon) {
      made.innerHTML = glyph(icon)
      if (text) made.append(text)
    }
    made.type = 'button'
    made.disabled = busy
    made.addEventListener('click', press)
    return made
  }
  const group = (className, ...parts) => {
    const made = node('div', className)
    made.append(...parts.filter(Boolean))
    return made
  }
  const lines = (...texts) => texts.filter(Boolean).map(text => node('p', 'pp-line', text))

  function when(iso, timeZone = ownZone) {
    try {
      return new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone
      }).format(new Date(iso))
    } catch {
      return String(iso)
    }
  }
  // The shell knows the devices, and a row may name a machine as the providers do.
  const names = new Map()
  const machineName = id =>
    shell.state()?.devices?.find(device => device.id === id)?.name ??
    names.get(id) ??
    (id === 'mac' && shell.surface !== 'portal' ? 'This Mac' : 'another computer')
  function nameMachines() {
    ask('providers.list', {})
      .then(({machines}) => {
        for (const machine of machines) names.set(machine.id, machine.name)
        draw()
      })
      .catch(() => {})
  }
  const cadenceOf = timing =>
    timing.cadence === 'interval'
      ? `Every ${timing.minutes} minutes`
      : CADENCES.find(([id]) => id === timing.cadence)?.[1]

  // ------------------------------------------------------------ reading
  // The date of the backup that the workspace was restored from, as the door tells it beside the rows.
  /** @type {string | null} */
  let restoredAt = null
  async function readAll(entry, input) {
    const found = []
    let cursor
    do {
      const got = await ask(entry, cursor ? {...input, cursor} : input)
      found.push(...got.items)
      if (got.restored !== undefined) restoredAt = got.restored?.backupAt ?? null
      cursor = got.next
    } while (cursor)
    return found
  }
  const read = () => readAll(goals ? 'workflows.goals' : 'workflows.schedules', {limit: PAGE, kept: true})

  // The operation of the run that may wait on a card: the newest slot that ran, or the last attempt.
  const lastRun = item =>
    goals
      ? (item.state.attempts.at(-1)?.operation ?? null)
      : (item.waits ?? item.marks.history.findLast(line => line.what === 'ran' && line.operation)?.operation ?? null)

  async function loadDetail(item) {
    // What stood stays until it is read again, so that a row keeps its parts and the focus while the list is read.
    const was = details.get(item.id)
    const detail = {slots: was?.slots ?? null, notes: was?.notes ?? [], cards: was?.cards ?? [], level: was?.level}
    details.set(item.id, detail)
    const mine = () => !disposed && details.get(item.id) === detail
    const jobs = []
    if (!goals && !item.kept && item.body.status !== 'done')
      jobs.push(
        ask('workflows.slots', {timing: item.body.timing, count: 5}).then(found => {
          detail.slots = found.slots
          detail.notes = found.notes
        })
      )
    const operation = lastRun(item)
    if (operation && !item.kept)
      jobs.push(
        ask('inspect', {operation, wait: 0}).then(result => {
          detail.cards =
            result?.state === 'waiting'
              ? result.data.filter(found => found.kind === 'card').map(found => found.value)
              : []
        })
      )
    if (picks(item))
      jobs.push(
        ask('providers.list', {}).then(found => {
          detail.level = levelOf(found.choices, item.id)
        })
      )
    // A part that did not load is left out, and the rest of the row stands.
    await Promise.all(jobs.map(job => job.catch(() => {})))
    if (mine()) draw()
  }

  // Whether the row has a provider choice of its own: a request to Luma, not a classic one and not a kept one.
  const picks = item =>
    !item.kept && (goals ? !item.body.classic && !item.body.automation : item.body.template.action === 'luma.ask')
  function levelOf(choices, id) {
    const pinned = name => choices.find(choice => choice.name === name)?.pin
    if (pinned('route.automation.' + id)) return 'saved'
    if (pinned('route.feature.' + (goals ? 'automations.run' : 'automations.schedule'))) return 'feature'
    return pinned('route.role.reasoning-only') ? 'role' : null
  }
  const levelLine = level =>
    level === undefined
      ? null
      : level === null
        ? 'No provider is chosen yet.'
        : level === 'feature'
          ? LEVELS.feature + (goals ? 'Goals.' : 'Schedules.')
          : LEVELS[level]

  let running = false,
    again = false
  async function refresh() {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        const next = await read()
        if (disposed) return
        items = next
        if (items.length && !names.size) nameMachines()
        for (const id of [...opened]) {
          const item = items.find(found => found.id === id)
          if (item) loadDetail(item)
          else close(id)
        }
        draw()
      } while (again)
    } catch (error) {
      if (!disposed) say('This list did not load again. ' + wordsOf(error.code))
    } finally {
      running = false
    }
  }

  // ------------------------------------------------------------ saving
  // A page saves with start and the action. base is the revision that the page showed.
  function start(action, input, base, universe = /** @type {string | null} */ (null)) {
    const sent = {action, input, key: uuid(), wait: 20, review: false, ...(universe && {universe})}
    return ask('start', base == null ? sent : {...sent, base})
  }
  function refused(result) {
    if (result?.state === 'done' && !result.problem) return null
    const at = result?.data?.find(found => found.kind === 'field')?.value
    const code = result?.problem
    const words = code ? wordsOf(code) : result?.state === 'waiting' ? 'It waits for your answer.' : 'It is under way.'
    return at && code ? `${words} (${at})` : words
  }
  // One press is one request. While it is out every button is off.
  async function act(run, done) {
    if (busy) return false
    busy = true
    draw()
    let ok = false
    try {
      const no = refused(await run())
      ok = !no
      say(no ?? done)
    } catch (error) {
      say(wordsOf(error.code))
    }
    busy = false
    if (disposed) return ok
    await refresh()
    draw()
    return ok
  }
  const change = (item, input, done) =>
    act(() => start(goals ? 'goals.change' : 'schedules.change', {[one]: item.id, ...input}, item.revision), done)

  const offUniverse = followUniverse(shell, () => {
    linked = null
    // A row of the Universe before closes. An open form and an open question stay as they are.
    for (const id of [...opened]) if (!items.some(item => item.id === id && listed(item))) close(id)
    if (ready) draw()
  })

  const offName = shell.universe?.on?.(() => {
    if (!disposed && told === null && (form || linked)) nameOpen()
  })

  function close(id) {
    if (linked === id) linked = null
    opened.delete(id)
    details.delete(id)
    pickers.get(id)?.handle.dispose()
    pickers.delete(id)
    if (asking?.id === id) asking = null
  }
  function toggle(item) {
    if (opened.has(item.id)) close(item.id)
    else {
      opened.add(item.id)
      loadDetail(item)
    }
    return draw()
  }

  // ------------------------------------------------------------ parts of a row
  // A schedule that nobody has said yes to yet is held for consent too, but nothing has changed for it.
  const neverStarted = item =>
    item.hold === 'consent' &&
    item.body.status === 'paused' &&
    !item.body.consent &&
    !item.marks.from &&
    !item.marks.history.length
  const notStarted = () => node('p', 'pp-line', 'Not started yet')
  const awayLine = () => node('p', 'pp-line', 'Its Universe is deleted')
  function holdBox(item) {
    if (!item.hold) return null
    if (!goals && neverStarted(item))
      return group(
        'pp-hold schedule-grant',
        notStarted(),
        item.away ? null : button('activate:' + item.id, 'Activate', () => confirm(item, 'activate'), 'btn primary')
      )
    const date = item.hold === 'restored' ? (restoredAt ?? backup()) : null
    const text =
      item.hold === 'restored'
        ? `${HOLDS.restored}${date ? ' of ' + when(date) : ''}. It waits until you have looked at it.`
        : (HOLDS[item.hold] ?? 'It waits for you.')
    const box = group('pp-hold schedule-grant', node('p', 'pp-line', 'On hold. ' + text))
    box.setAttribute('role', 'group')
    // Consent is given by activating, every other hold by a review of its own.
    if (item.hold === 'consent' && item.away) return box
    if (item.hold === 'consent')
      box.append(button('activate:' + item.id, 'Activate', () => confirm(item, 'activate'), 'btn primary'))
    else
      box.append(
        button(
          'review:' + item.id,
          'Review',
          () => change(item, {op: 'review', hold: item.hold}, 'Reviewed. It can run again.'),
          'btn primary'
        )
      )
    return box
  }

  function cardsOf(item) {
    const found = details.get(item.id)?.cards ?? []
    if (!found.length) return null
    const box = group('pp-waits', node('p', 'pp-line', 'Waits for you. It goes on when you have answered.'))
    for (const value of found) {
      let held = cards.get(value.handoff)
      if (!held) {
        const at = node('div', 'pp-card')
        held = {at, handle: requestCard(at, value, {client: shell.engine})}
        cards.set(value.handoff, held)
      }
      box.append(held.at)
    }
    return box
  }

  function picker(item) {
    if (!picks(item)) return null
    let held = pickers.get(item.id)
    if (!held) {
      const at = node('div', 'pp-picker')
      held = {
        at,
        changed: false,
        handle: scoped(at, {level: 'step', name: 'route.automation.' + item.id, shell, clock})
      }
      // Every choice inside it is a native control, and its change reaches this box.
      at.addEventListener('change', () => {
        held.changed = true
        draw()
      })
      pickers.set(item.id, held)
    }
    const box = group('pp-provider', node('h3', null, 'Provider'))
    box.append(...lines(`It holds for every step of this ${one}.`, levelLine(details.get(item.id)?.level)), held.at)
    if (held.changed && !goals && item.body.consent) {
      const ended = node('p', 'pp-line', 'You changed the provider, so your consent has ended. Activate it again.')
      ended.setAttribute('role', 'status')
      box.append(
        ended,
        button('again:' + item.id, 'Activate again', async () => {
          held.changed = false
          await refresh()
          confirm(items.find(found => found.id === item.id) ?? item, 'activate')
        })
      )
    }
    return box
  }

  // What a yes allows, said before the press.
  function allowed(item, level = details.get(item.id)?.level) {
    const {timing, template, exact} = item.body
    const asks =
      template.action === 'luma.ask'
        ? [`It asks Luma: “${template.input.text.slice(0, 200)}”`, `It runs on ${machineName(template.input.machine)}.`]
        : template.action === 'automations.run'
          ? ['It starts a saved workflow, as that workflow stands now.']
          : ['It runs as it did before the update.']
    return lines(
      `${cadenceOf(timing)}, by the clock of ${timing.timeZone}. It runs by itself, also when you are away.`,
      ...asks,
      levelLine(level),
      'It can use everything Luma can use now, with the providers that are allowed now. When that changes, it waits for you again.',
      exact
        ? 'It keeps running its exact command without asking you.'
        : 'A step that needs you still waits for your answer.'
    )
  }
  function confirm(item, what) {
    asking = {id: item.id, what}
    if (what === 'skip') {
      // The slot that is shown is the one that the press skips.
      const held = /** @type {any} */ ({id: item.id, what, slot: item.next})
      asking = held
      ask('workflows.slots', {timing: item.body.timing, count: 5})
        .then(({slots}) => {
          if (disposed || asking !== held) return
          held.following = slots.find(slot => Date.parse(slot) > Date.parse(held.slot))
          draw()
        })
        .catch(() => {})
    }
    draw()
    const yes = {activate: 'on:', remove: 'remove-yes:', skip: 'skip-yes:'}[what]
    built.get(yes + item.id)?.focus()
  }
  const activate = item =>
    act(
      () => start('workflows.activate', {schedule: item.id, on: true}, item.revision),
      'It is on. Nothing runs for the time before now.'
    )
  // The two slots of Skip next, in the time of the schedule, of this device and of UTC.
  function skipSlots(zone, slot, following) {
    const list = node('dl', 'skip-slots')
    const local = localZone()
    for (const [label, iso] of [
      ['Skip this slot', slot],
      ['Following slot', following]
    ]) {
      if (!iso) continue
      const time = node('time', 'slot-time', `${shortTime(iso, zone)} · ${zone}`)
      if (local !== zone) time.append(node('span', 'meta', `${shortTime(iso, local)} · ${local} (local)`))
      const value = node('dd')
      value.append(time, node('span', 'meta', iso.slice(0, 16).replace('T', ' ') + ' UTC'))
      list.append(node('dt', null, label), value)
    }
    return list
  }
  function confirmBox(item) {
    const {what, slot, following} = /** @type {any} */ (asking)
    const cancel = button('cancel:' + item.id, 'Cancel', () => {
      asking = null
      draw()
    })
    if (what === 'skip') {
      const yes = button(
        'skip-yes:' + item.id,
        'Skip next',
        () => {
          asking = null
          return change(item, {op: 'skip', slot}, 'Skipped.')
        },
        'btn primary'
      )
      const box = group(
        'pp-confirm',
        node('p', 'skip-title', item.title),
        skipSlots(item.body.timing.timeZone, slot, following),
        node('p', 'pp-line', 'Work already in progress will continue. The schedule stays active for future runs.'),
        group('row', yes, cancel)
      )
      box.setAttribute('role', 'group')
      return box
    }
    const box =
      what === 'activate'
        ? group(
            'pp-confirm',
            ...allowed(item),
            group(
              'row',
              button(
                'on:' + item.id,
                'Turn on',
                () => {
                  asking = null
                  return activate(item)
                },
                'btn primary'
              ),
              cancel
            )
          )
        : group(
            'pp-confirm',
            node('p', 'pp-line', 'Its earlier runs stay.'),
            group(
              'row',
              button(
                'remove-yes:' + item.id,
                'Remove',
                () => {
                  asking = null
                  return change(item, {op: 'remove'}, 'Deleted.')
                },
                'btn danger'
              ),
              cancel
            )
          )
    box.setAttribute('role', 'group')
    return box
  }

  function ceilingBox(item) {
    const {ceiling, exact} = item.body
    const out = []
    if (ceiling) {
      const box = group('pp-ceiling schedule-grant', node('p', 'pp-line', 'Uses what it could use before the update.'))
      box.setAttribute('role', 'group')
      if (ceiling.left.length) {
        box.append(node('p', 'pp-line', 'These tools of before are not in this version, and give it nothing:'))
        const list = node('ul', 'pp-plain')
        for (const id of ceiling.left) list.append(node('li', null, id))
        box.append(list)
      }
      if (!item.kept)
        box.append(
          ...allowed(item),
          button('lift:' + item.id, 'Allow everything Luma can use now', () => activate(item))
        )
      out.push(box)
    }
    if (exact) out.push(node('p', 'meta pp-exact', 'Runs this exact command without asking you.'))
    return out
  }

  const noteOf = note =>
    note.change === 'forward'
      ? `The clocks go forward that day, so it runs at ${note.wall}.`
      : `${note.wall} comes twice that day. It runs the first time.`
  function slotList(item, found, notes, title) {
    const {timing, status} = item.body
    const cancelled = new Set((item.marks?.cancelled ?? []).map(slot => Date.parse(slot)))
    const list = node('ul', 'pp-slots')
    for (const slot of found) {
      const row = node('li')
      const note = notes.find(one => one.slot === slot)
      row.append(node('span', 'pp-time', when(slot, timing.timeZone)))
      if (note) row.append(node('span', 'meta', noteOf(note)))
      if (!item.id || item.kept) {
        // A preview in the form, or a row that cannot be started.
      } else if (cancelled.has(Date.parse(slot)))
        row.append(
          node('span', 'meta', 'Skipped.'),
          button(`unskip:${item.id}:${slot}`, 'Undo skip', () =>
            change(item, {op: 'unskip', slot}, 'That run is back.')
          )
        )
      else if (status === 'active' && !item.hold)
        row.append(button(`skip:${item.id}:${slot}`, 'Skip', () => change(item, {op: 'skip', slot}, 'Skipped.')))
      list.append(row)
    }
    return group('pp-next', node('h3', null, title), found.length ? list : node('p', 'pp-line', 'No further run.'))
  }

  // The chat of one run. The chats of a removed device are seen by nobody, so a kept row offers none.
  const openChat = (item, {chat, operation}) =>
    chat && !item.kept ? button('chat:' + operation, 'Open chat', () => shell.go('chat', chat)) : null

  function history(item) {
    const {pending, history: past} = item.marks
    if (!pending && !past.length) return null
    const zone = item.body.timing.timeZone
    const list = node('ul', 'pp-plain')
    if (pending) list.append(node('li', null, `Starting: ${when(pending.slot, zone)}`))
    for (const line of [...past].reverse()) {
      const why =
        line.what === 'skipped' && line.code === 'limit_reached'
          ? ', because the run before it had not ended'
          : line.code
            ? '. ' + wordsOf(line.code)
            : ''
      const row = node('li', 'pp-' + line.what, `${HISTORY[line.what] ?? line.what}: ${when(line.slot, zone)}${why}`)
      row.append(...[openChat(item, line)].filter(Boolean))
      list.append(row)
    }
    return group('pp-history', node('h3', null, 'Earlier runs'), list)
  }

  // ------------------------------------------------------------ a card
  const localZone = () => ownZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
  function shortTime(iso, timeZone) {
    try {
      return new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone
      }).format(new Date(iso))
    } catch {
      return String(iso)
    }
  }
  const badge = (text, muted) => node('span', muted ? 'badge muted' : 'badge', text)
  // The head of a card: its state, what it is, and at the right what takes it away.
  function top(state, muted, meta, ...after) {
    const made = group('row', badge(state, muted), node('span', 'meta', meta))
    if (after.some(Boolean)) made.append(node('div', 'flex'), ...after.filter(Boolean))
    return made
  }
  const keptLine = ({removed}) =>
    node(
      'p',
      'meta',
      `Kept from ${machineName(removed.device)}, which was removed on ${when(removed.at)}. It cannot be started.`
    )
  // What the card opens: the button says how much there is, and the parts below it are read when it is open.
  function disclosure(item, text, parts) {
    const open = opened.has(item.id)
    const press = button('open:' + item.id, text, () => toggle(item), 'pp-disclose')
    press.disabled = false
    press.setAttribute('aria-expanded', String(open))
    const made = group('schedule-details', press)
    if (open) made.append(group('pp-open', ...parts()))
    return made
  }

  // ------------------------------------------------------------ a schedule
  function scheduleCard(item) {
    const {status, template, timing} = item.body
    const state = item.kept
      ? 'Kept'
      : item.waits
        ? RUNS.waiting
        : neverStarted(item)
          ? 'Draft'
          : item.hold
            ? 'On hold'
            : status === 'active'
              ? 'Active'
              : status === 'done'
                ? 'No further runs'
                : 'Paused'
    const trash = !item.kept && button('remove:' + item.id, null, () => confirm(item, 'remove'), 'icon', 'Trash2')
    if (trash) {
      trash.setAttribute('aria-label', 'Remove schedule')
      trash.title = 'Remove schedule'
    }
    const out = [
      top(state, state !== 'Active', `${cadenceOf(timing)} · ${timing.timeZone}`, trash),
      node('h3', null, item.title || 'Untitled schedule')
    ]
    if (item.away) out.push(awayLine())
    if (item.next && !item.kept) out.push(nextRun(item.next, timing.timeZone))
    const asked = template.action === 'luma.ask' ? template.input : null
    const what = asked ? 'Luma' : template.action === 'automations.run' ? 'Workflow' : 'Command'
    const on = asked?.machine ?? template.today?.target
    const meta = node('div', 'scheduled-agent-meta')
    meta.innerHTML = glyph('Layers3')
    meta.append(node('bdi', null, what))
    if (on) meta.append(' · ' + machineName(on))
    out.push(meta)
    if (asked) {
      const prompt = node('p', 'scheduled-prompt', asked.text)
      prompt.dir = 'auto'
      out.push(prompt)
    }
    if (item.removed) {
      const line = node('p', 'scheduled-prompt', item.removed)
      line.dir = 'auto'
      out.push(line)
    }
    if (item.kept) out.push(keptLine(item.body), ...ceilingBox(item))
    else out.push(holdBox(item), ...ceilingBox(item))
    const past = item.marks.history.length
    out.push(
      disclosure(item, `Task and history · ${past} recent ${past === 1 ? 'run' : 'runs'}`, () => {
        if (item.kept) return [history(item)]
        const detail = details.get(item.id)
        return [
          cardsOf(item),
          detail?.slots
            ? slotList(item, detail.slots, detail.notes, status === 'active' ? 'Next runs' : 'Would run')
            : null,
          history(item),
          picker(item)
        ]
      })
    )
    if (!item.kept) out.push(scheduleActs(item))
    return article(item, 'goal scheduled', out)
  }
  function nextRun(iso, timeZone) {
    const made = node('div', 'next-run')
    made.innerHTML = glyph('Clock3')
    const text = node('span', null, `Next run · ${shortTime(iso, timeZone)} · ${timeZone}`)
    const local = localZone()
    if (local !== timeZone) text.append(node('span', 'meta', `${shortTime(iso, local)} · ${local} (local)`))
    made.append(text)
    return made
  }
  function scheduleActs(item) {
    const {status, template} = item.body
    const acts = group('row')
    if (template.action !== 'classic' && !item.hold && !item.away)
      acts.append(
        button(
          'now:' + item.id,
          'Run now',
          () => act(() => ask('workflows.now', {schedule: item.id, key: uuid()}), 'Started. It moves no planned run.'),
          'btn',
          'Play'
        )
      )
    if (status === 'active') {
      const next = item.next
      const skipped = (item.marks.cancelled ?? []).some(slot => Date.parse(slot) === Date.parse(next))
      if (next && !item.hold && !item.away && !skipped && item.body.timing.cadence !== 'once')
        acts.append(button('skipnext:' + item.id, 'Skip next', () => confirm(item, 'skip')))
      acts.append(
        button('pause:' + item.id, 'Pause', () =>
          act(() => start('workflows.activate', {schedule: item.id, on: false}, item.revision), 'Paused.')
        )
      )
    } else if (!item.hold && !item.away)
      acts.append(button('activate:' + item.id, 'Activate', () => confirm(item, 'activate')))
    acts.append(button('edit:' + item.id, 'Edit', () => openForm(item)))
    const extra = transferActs(item)
    if (extra.length) acts.append(more(item, extra))
    return acts
  }

  // ------------------------------------------------------------ to another Universe
  function transferActs(item) {
    const to = !item.kept && words(shell, item.universe)
    if (!to) return []
    const copyable = goals ? !item.body.classic : item.body.template.action !== 'classic'
    const act = (key, text, press) => ({key: key + ':' + item.id, text, press, icon: ''})
    return [
      act('move', to.move, () => transfer(item, 'Move')),
      ...(copyable ? [act('copy', to.copy, () => transfer(item, 'Copy'))] : [])
    ]
  }
  // A move takes the row as it stands. A copy opens the form filled in, and nothing of it runs.
  function transfer(item, verb) {
    let target = /** @type {string | null} */ (null)
    openTransfer({
      shell,
      verb,
      name: item.title || 'Untitled ' + one,
      home: item.universe ?? null,
      from: built.get('more:' + item.id),
      document,
      ...(verb === 'Move'
        ? {
            run: to => moveItem(shell, one, item.id, item.revision, to),
            done: () => void refresh()
          }
        : {
            said: null,
            run: async to => void (target = to),
            done: () => openForm(null, null, {item, universe: target})
          })
    })
  }

  // ------------------------------------------------------------ a goal
  const figures = count =>
    [
      count.calls != null && count.calls + ' calls',
      count.input != null && count.input + ' input tokens',
      count.output != null && count.output + ' output tokens'
    ]
      .filter(Boolean)
      .join(', ')
  const final = state => !['running', 'waiting'].includes(state)

  // A goal holds no time of its own making: the review that its save wrote does, until a later one replaced it.
  const madeAt = ({was, classic, reviewed}) =>
    was?.createdAt ?? classic?.createdAt ?? (reviewed?.holds?.length === 0 ? reviewed.at : null)
  const madeWhen = at => {
    try {
      return new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: ownZone
      }).format(new Date(at))
    } catch {
      return null
    }
  }
  // A new one from this one: what was asked, where, and what it was limited to.
  const draftOf = ({brief, references, machine, evidence, budget}) => ({
    text: brief,
    references,
    machine,
    evidence,
    budget
  })

  function goalCard(item) {
    const {status, evidence, brief, machine} = item.body
    const {attempts} = item.state
    const last = attempts.at(-1) ?? null
    const state = item.kept
      ? 'Kept'
      : item.hold
        ? 'On hold'
        : status === 'active'
          ? (RUNS[last?.state] ?? 'In progress')
          : GOALS[status]
    const made = madeAt(item.body)
    const meta = [
      machine && machineName(machine),
      made && madeWhen(made),
      attempts.length > 1 && `Attempt ${attempts.length}`
    ]
    const title = item.title || 'Untitled goal'
    const out = [
      top(state, item.kept || ['cancelled', 'accepted'].includes(status), meta.filter(Boolean).join(' · ')),
      node('h3', null, title)
    ]
    if (brief && brief !== title) out.push(node('p', 'scheduled-prompt', brief))
    if (evidence) out.push(node('p', 'meta', 'Evidence asked for: ' + evidence))
    if (item.away) out.push(awayLine())
    if (item.kept) out.push(keptLine(item.body))
    else out.push(holdBox(item) ?? (status === 'planned' ? notStarted() : null))
    const count = attempts.length
    out.push(
      disclosure(item, `Task and history · ${count} ${count === 1 ? 'attempt' : 'attempts'}`, () => goalParts(item))
    )
    if (!item.kept) out.push(goalActs(item, last))
    return article(item, 'goal', out)
  }
  function goalParts(item) {
    const {budget, deadline} = item.body
    const {attempts, left} = item.state
    const out = item.kept ? [] : [cardsOf(item)]
    if (budget) {
      const tokens = budget.input != null || budget.output != null
      out.push(
        group(
          'pp-left',
          node('h3', null, 'What is left'),
          ...lines(
            `Left: ${figures(left) || 'no limit'}. Budget: ${figures(budget) || 'no limit'}.`,
            tokens && TOKENS,
            tokens && UNCOUNTED
          )
        )
      )
    }
    if (deadline) out.push(...lines('Until ' + when(deadline)))
    if (attempts.length) {
      const list = node('ul', 'pp-attempts')
      for (const attempt of attempts) {
        const row = node('li')
        row.append(
          node('strong', null, `Attempt ${attempt.attempt}`),
          node('span', 'meta', `${RUNS[attempt.state] ?? attempt.state}. Used ${figures(attempt.spent)}.`)
        )
        const proof = node('ul', 'pp-plain')
        for (const receipt of attempt.evidence)
          proof.append(
            node(
              'li',
              null,
              [receipt.action, receipt.outcome, receipt.proof && 'proof: ' + receipt.proof, receipt.target?.kind]
                .filter(Boolean)
                .join(' · ')
            )
          )
        row.append(attempt.evidence.length ? proof : node('span', 'meta', 'No evidence yet.'))
        row.append(...[openChat(item, attempt)].filter(Boolean))
        list.append(row)
      }
      out.push(group('pp-evidence', node('h3', null, 'Attempts and their evidence'), list))
    }
    if (!item.kept) out.push(picker(item))
    return out
  }
  // What fits the state comes first. A row holds four buttons: where there are more, the fourth is "…".
  function goalActs(item, last) {
    const {status, classic} = item.body
    const acts = []
    const add = (key, text, press, icon = '') => acts.push({key: key + ':' + item.id, text, press, icon})
    const go = (op, done) => act(() => ask('workflows.goal', {goal: item.id, op}), done)
    const idle = !last || final(last.state)
    const over = !['planned', 'active', 'stopped'].includes(status)
    if (last?.chat) add('view', 'View chat', () => shell.go('chat', last.chat), 'MessageSquareText')
    if (status === 'planned' && !item.hold && !item.away) add('start', 'Start', () => go('start', 'Started.'))
    if (status === 'active' && !idle)
      add('stop', 'Stop', () =>
        act(async () => {
          const result = await start('goals.change', {goal: item.id, op: 'stop'}, item.revision)
          if (!refused(result)) await ask('stop', {operation: last.operation})
          return result
        }, 'Stopped.')
      )
    if ((status === 'stopped' || (status === 'active' && idle && last)) && !item.hold && !item.away)
      add('resume', 'Resume', () => go('resume', 'A new attempt has started.'))
    if (['active', 'stopped'].includes(status) && idle)
      add('accept', 'Accept', () => change(item, {op: 'accept'}, 'Accepted.'))
    if (!over && !classic) add('edit', 'Edit', () => openForm(item))
    add('use', 'Use again', () => openForm(null, draftOf(item.body)))
    add('schedule', 'Schedule', () => shell.go('schedules', {draft: draftOf(item.body)}), 'CalendarClock')
    if (over) add('remove', 'Remove', () => confirm(item, 'remove'))
    else add('end', 'Cancel this goal', () => change(item, {op: 'cancel'}, 'Cancelled.'))
    const extra = transferActs(item)
    const shown = acts.length + (extra.length ? 1 : 0) > 4 ? 3 : acts.length
    const row = group('row')
    row.append(
      ...acts
        .slice(0, shown)
        .map((one, n) =>
          button(
            one.key,
            one.text,
            one.press,
            one.text === 'Remove' ? 'btn danger' : n ? 'btn' : 'btn primary',
            one.icon
          )
        )
    )
    const rest = [...acts.slice(shown), ...extra]
    if (rest.length) row.append(more(item, rest))
    return row
  }
  function more(item, acts) {
    const items = acts.map(one =>
      button(
        one.key,
        one.text,
        () => {
          menu = null
          made.details.open = false
          return one.press()
        },
        '',
        one.icon
      )
    )
    // The page draws itself again, so it holds which row has its menu open.
    const made = rowMenu(
      {
        name: item.title,
        items,
        open: menu === item.id,
        toggle(open) {
          if (open) menu = item.id
          else if (menu === item.id) menu = null
        }
      },
      document
    )
    made.details.classList.add('start')
    keyed(made.summary, 'more:' + item.id)
    return made.details
  }

  function article(item, className, parts) {
    const made = node('article', className)
    made.id = `${one}-${item.id}`
    const [first, ...rest] = parts.filter(Boolean)
    const there = otherName(shell, item.universe)
    made.append(first, ...(there ? [node('p', 'pp-line', there)] : []), ...rest)
    return made
  }

  // ------------------------------------------------------------ the form
  function field(name, label, made, more = {}) {
    const wrap = node('label', 'field')
    if (made.tagName === 'TEXTAREA') made.dir = 'auto'
    keyed(made, 'f:' + name)
    Object.assign(made, more)
    made.value = form.values[name] ?? ''
    const keep = () => {
      form.values[name] = made.value
      fillYes()
    }
    made.addEventListener('input', keep)
    made.addEventListener('change', () => {
      keep()
      if (['first', 'cadence', 'zone', 'minutes'].includes(name)) preview()
      // A choice can change which fields stand.
      if (made.tagName === 'SELECT') draw()
    })
    wrap.append(node('span', null, label), made)
    return wrap
  }
  function select(name, label, choices) {
    const made = node('select')
    for (const [id, text] of choices) {
      const option = node('option', null, text)
      option.value = id
      made.append(option)
    }
    return field(name, label, made)
  }

  /** @param {any} item @param {any} [draft] @param {{item: any, universe: string | null} | null} [copy] */
  function openForm(item, draft = null, copy = null) {
    const was = (item ?? copy?.item)?.body ?? null
    const stored = goals ? was?.references : was?.template.input?.references
    form = {
      item: item ?? null,
      // What is made goes to the Universe that the form was opened in, also after a switch.
      universe: item ? (item.universe ?? null) : (copy?.universe ?? chosen()),
      copy: !!copy,
      values: {},
      error: null,
      preview: null,
      workflows: null,
      classic: was?.template?.action === 'classic',
      machines: [],
      // What a row holds is sent back as it is, until a reference is added or taken out.
      stored: stored ?? [],
      references: (draft?.references ?? stored ?? []).map(full),
      changed: !item,
      add: null,
      picker: null,
      more: false,
      yes: node('div', 'schedule-grant'),
      level: undefined,
      box: node('div')
    }
    form.box.id = 'schedule-preview'
    form.box.setAttribute('role', 'status')
    if (goals)
      form.values = {
        brief: was?.brief ?? draft?.text ?? '',
        machine: was?.machine ?? draft?.machine ?? 'mac',
        evidence: was?.evidence ?? draft?.evidence ?? '',
        calls: (was ?? draft)?.budget?.calls ?? '',
        input: (was ?? draft)?.budget?.input ?? '',
        output: (was ?? draft)?.budget?.output ?? '',
        workflow: was?.automation?.id ?? ''
      }
    else {
      const now = clock?.now?.() ?? Date.now()
      // A copy of a time that has passed starts in an hour, as a new one does.
      const past = !!copy && Date.parse(was.timing.firstAt) < now
      const zone = was?.timing.timeZone ?? ownZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
      form.values = {
        name: (item ?? copy?.item)?.title ?? '',
        what: was?.template.action === 'automations.run' ? was.template.input.automation : '',
        text: was?.template.action === 'luma.ask' ? was.template.input.text : (draft?.text ?? ''),
        machine: was?.template.input?.machine ?? draft?.machine ?? 'mac',
        cadence: was?.timing.cadence ?? 'once',
        first: wallTime(was && !past ? was.timing.firstAt : new Date(now + 3600000), zone),
        zone,
        minutes: was?.timing.minutes ?? 60,
        missed: was?.missed ?? 'latest'
      }
      form.first = form.values.first
    }
    // A goal can name a workflow that is written in words. A drawn one stands behind the switch DRAWN.
    if (goals || drawn)
      readAll('workflows.list', {limit: PAGE})
        .then(found => {
          if (!form || disposed) return
          form.workflows = found.filter(flow => drawn || flow.mode !== 'drawn')
          draw()
        })
        .catch(() => {})
    if (!form.classic) {
      // A copy keeps the computer it was on.
      readMachines(form, draft?.machine ?? copy?.item.body.machine ?? copy?.item.body.template?.input.machine)
      nameReferences(form)
    }
    if (!goals) preview()
    draw()
    built.get(focusKey())?.focus()
  }
  // The field that takes the focus: what is asked, and the name where nothing is asked.
  const focusKey = () => (goals ? 'f:brief' : built.has('f:text') ? 'f:text' : 'f:name')

  // The machines of the message box of the chat, with this computer first. A new one is set to the first.
  function readMachines(held, chosen) {
    const before = held.values.machine
    ask('providers.list', {})
      .then(({machines, own, choices}) => {
        if (disposed || form !== held) return
        held.level = levelOf(choices, null)
        for (const machine of machines) names.set(machine.id, machine.name)
        held.machines = [...machines].sort((a, b) => Number(b.id === own) - Number(a.id === own))
        if (!held.item && !chosen && held.values.machine === before && held.machines.length)
          held.values.machine = held.machines[0].id
        draw()
      })
      .catch(() => {})
  }
  // A stored reference has no name. It is asked for, and the kind stands where none comes.
  function nameReferences(held) {
    for (const reference of held.references.filter(one => one.label == null))
      ask('references.resolve', {reference})
        .then(found => {
          if (disposed || form !== held || !found.item?.title) return
          reference.label = Array.from(found.item.title).slice(0, 200).join('')
          draw()
        })
        .catch(() => {})
  }
  function machineField() {
    const listed = form.machines.map(m => [m.id, m.online ? m.name : `${m.name} (offline)`])
    const chosen = form.values.machine
    if (!listed.some(([id]) => id === chosen)) listed.push([chosen, machineName(chosen)])
    return select('machine', 'Machine', listed)
  }
  function addReference(reference) {
    if (form.references.length >= MOST_REFERENCES) return say('Take a reference out first.')
    if (form.references.some(one => one.kind === reference.kind && one.id === reference.id)) return
    form.references = [...form.references, reference]
    form.changed = true
    draw()
  }
  // @ at the start of a word in what is asked opens Add reference, and a pick takes the @ out again.
  function mentions(name, box) {
    const made = /** @type {any} */ (box).querySelector('textarea')
    made.addEventListener('input', event => {
      const at = made.selectionStart
      if (event.data !== '@' || !/(^|\s)@$/.test(made.value.slice(0, at))) return
      form.mention = {name, at: at - 1}
      form.picker.open('')
    })
    return box
  }
  function referenceBox() {
    const held = form
    // The button keeps its node: the picker closes when the element it was opened from leaves the page.
    if (!held.add) {
      held.add = button(
        'ref-add',
        '@ Reference',
        () => {
          held.mention = null
          held.picker.open('')
        },
        'lm-trigger'
      )
      held.add.title = 'Add a reference'
      held.add.setAttribute('aria-label', 'Add reference')
      held.picker = makePicker({
        client: shell.engine,
        universe: () => form?.universe ?? null,
        anchor: held.add,
        kinds: KINDS,
        onPick: reference => {
          if (form !== held) return
          const {name, at} = held.mention ?? {}
          const text = held.values[name]
          if (text?.[at] === '@') held.values[name] = text.slice(0, at) + text.slice(at + 1)
          held.mention = null
          addReference(reference)
        }
      })
    }
    keyed(held.add, 'ref-add').disabled = busy
    const list = node('ul', 'pp-plain')
    held.references.forEach((reference, at) => {
      const row = node('li', 'pp-reference')
      row.append(
        chip(reference, {client: shell.engine, go: undefined}),
        button('ref-remove:' + at, 'Remove', () => {
          held.references = held.references.filter(one => one !== reference)
          held.changed = true
          draw()
        })
      )
      list.append(row)
    })
    return group('pp-references', list, held.add)
  }

  function timingOf() {
    const {cadence, first, zone, minutes} = form.values
    const was = form.item?.body.timing
    // A first time that was not touched stays as it is, with the choice it made where a time comes twice.
    const kept = was && first === form.first && zone === was.timeZone
    const found = kept ? [Date.parse(was.firstAt)] : occurrences(first, calendar(zone))
    if (!found.length) throw Error('That time does not exist on that day in that time zone. Choose another.')
    const timing = {cadence, firstAt: new Date(found[0]).toISOString(), timeZone: zone}
    return cadence === 'interval' ? {...timing, minutes: Number(minutes)} : timing
  }
  const whole = text => (String(text).trim() === '' ? undefined : Number(text))
  function inputOf() {
    const values = form.values,
      was = form.item?.body ?? null
    if (goals) {
      const budget = {calls: whole(values.calls), input: whole(values.input), output: whole(values.output)}
      for (const name of Object.keys(budget)) if (budget[name] === undefined) delete budget[name]
      return {
        brief: values.brief,
        evidence: values.evidence,
        budget,
        automation: values.workflow,
        machine: values.machine,
        ...(form.changed ? {references: form.references.map(slim)} : {})
      }
    }
    // The command of a simple schedule stays as it is.
    if (form.classic) return {name: values.name, timing: timingOf()}
    const kept = was?.template.action === 'luma.ask' ? was.template : null
    const template = values.what
      ? {action: 'automations.run', input: {automation: values.what}}
      : {
          action: 'luma.ask',
          input: {
            text: values.text,
            references: form.changed ? form.references.map(slim) : form.stored,
            machine: values.machine
          },
          ...(kept?.pin ? {pin: kept.pin} : {}),
          ...(kept?.budget ? {budget: kept.budget} : {})
        }
    return {name: values.name, timing: timingOf(), template, missed: values.missed}
  }

  // The next runs of what the form says, in its own box, so that the fields keep their nodes and their focus.
  async function preview() {
    const held = form
    let timing, found, problem
    try {
      timing = timingOf()
      found = await ask('workflows.slots', {timing, count: 3})
    } catch (error) {
      problem = error.code ? 'Luma cannot work out these times. Check the first run and the time zone.' : error.message
    }
    if (disposed || form !== held) return
    held.box.className = problem ? 'invalid' : ''
    held.box.replaceChildren(problem ? node('p', 'pp-line', problem) : previewTable(timing, found))
  }
  function previewTable(timing, {slots, notes}) {
    if (!slots.length) return node('p', 'pp-line', 'No further run.')
    const local = localZone()
    const zones = local === timing.timeZone ? [local] : [timing.timeZone, local]
    const table = node('table')
    const head = node('tr')
    head.append(...zones.map(zone => node('th', null, zone === local ? zone + ' · Local' : zone)))
    const body = node('tbody')
    for (const slot of slots) {
      const row = node('tr')
      row.append(...zones.map(zone => node('td', null, shortTime(slot, zone))))
      body.append(row)
      const note = notes.find(one => one.slot === slot)
      if (note) {
        const line = node('tr')
        const cell = node('td', 'meta', noteOf(note))
        cell.colSpan = zones.length
        line.append(cell)
        body.append(line)
      }
    }
    const title = node('thead')
    title.append(head)
    table.append(node('caption', null, slots.length === 1 ? 'Next run' : `Next ${slots.length} runs`), title, body)
    return table
  }
  // What the yes of a new schedule allows, in the words of Turn it on, from what the press will send.
  function fillYes() {
    if (goals || !form || form.item) return
    let lines = []
    try {
      const {timing, template} = /** @type {any} */ (inputOf())
      lines = allowed({body: {timing, template, exact: null}}, template.action === 'luma.ask' ? form.level : undefined)
    } catch {
      // There is no time to say yet, and a press says why.
    }
    form.yes.replaceChildren(...lines)
  }

  // The row that a save has just made. Its whole content is compared, so that a press starts what was shown and
  // nothing else.
  function isMade(row, input) {
    const {body} = row
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    const refs = list => (list ?? []).map(slim)
    if (goals)
      return (
        body.status === 'planned' &&
        body.brief.trim() === input.brief.trim() &&
        same(body.evidence || null, input.evidence || null) &&
        body.machine === input.machine &&
        same(body.automation?.id, input.automation || null) &&
        same(refs(body.references), refs(input.references)) &&
        ['calls', 'input', 'output'].every(name => same(body.budget?.[name], input.budget[name]))
      )
    const {timing, template} = input
    const made = body.template
    return (
      made.action === template.action &&
      ['cadence', 'firstAt', 'timeZone', 'minutes'].every(name => same(body.timing[name], timing[name])) &&
      body.missed === input.missed &&
      same(made.input.automation, template.input.automation) &&
      same(made.input.text, template.input.text) &&
      same(made.input.machine, template.input.machine) &&
      same(refs(made.input.references), refs(template.input.references))
    )
  }
  // -> null where it has started, or the words of why it has not.
  async function startMade(before, input) {
    try {
      const row = (await read()).find(
        row => !before.has(row.id) && row.revision === 1 && !row.kept && !row.draftedBy && isMade(row, input)
      )
      if (!row) return 'It was not found again.'
      if (!goals) return refused(await start('workflows.activate', {schedule: row.id, on: true}, row.revision))
      const result = await ask('workflows.goal', {goal: row.id, op: 'start'})
      return result?.problem ? wordsOf(result.problem) : null
    } catch (error) {
      return wordsOf(error.code)
    }
  }

  async function save(go = false) {
    let input
    try {
      // A schedule without a name takes it from what is asked, or from the workflow that it starts.
      if (!goals && !form.values.name.trim())
        form.values.name = (
          form.values.what
            ? (form.workflows?.find(flow => flow.id === form.values.what)?.title ?? '')
            : form.values.text
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60)
      input = inputOf()
    } catch (error) {
      form.error = error.message
      return draw()
    }
    const item = form.item
    const done = item
      ? goals
        ? 'Saved.'
        : 'Saved. It is paused until you activate it again.'
      : goals
        ? go
          ? 'Started.'
          : 'Saved. It starts when you press Start.'
        : go
          ? 'It is on. Nothing runs for the time before now.'
          : 'Saved. It is paused until you activate it.'
    const sent = item ? {[one]: item.id, op: 'edit', ...input} : {op: 'create', ...input}
    const held = form
    const universe = item ? null : sendable(shell, held.universe)
    const before = new Set(items.map(row => row.id))
    let why = null
    form = null
    const ok = await act(async () => {
      const result = await start(goals ? 'goals.change' : 'schedules.change', sent, item?.revision ?? null, universe)
      // What was saved stays, whatever becomes of its start.
      if (go && !refused(result)) why = await startMade(before, input)
      return result
    }, done)
    if (ok && why && !disposed) say(`Saved, but it was not ${goals ? 'started' : 'turned on'}. ${why}`)
    // What was written stays in the form where Luma did not take it.
    if (!ok && !disposed) {
      held.error = status.textContent
      form = held
      draw()
    }
  }

  // What a simple schedule runs, shown and not changed.
  function commandBox(today) {
    const steps = node('ul', 'pp-plain')
    for (const step of today?.steps ?? []) steps.append(node('li', null, step.title || step.action || step.kind))
    return group(
      'pp-command',
      node('h3', null, 'Command'),
      ...lines(today?.brief, today?.target && 'On ' + machineName(today.target)),
      steps
    )
  }

  const formTitle = () => (form.item ? `Edit ${one}` : form.copy ? `Copy ${one}` : `New ${one}`)
  // A part of the form that stays closed until it is asked for.
  function folded(text, ...parts) {
    const made = node('details', 'schedule-details')
    made.open = form.more
    const held = form
    made.addEventListener('toggle', () => (held.more = made.open))
    made.append(node('summary', null, text), ...parts.filter(Boolean))
    return made
  }
  function formBox() {
    const box = node('form', 'pp-form')
    box.setAttribute('aria-label', formTitle())
    box.addEventListener('submit', event => {
      event.preventDefault()
      // Enter never says yes: only the edit of one that exists is saved by it.
      if (form?.item) save()
    })
    // Those of the form's Universe, and the one that the row already names.
    const named = goals ? form.values.workflow : form.values.what
    const flows = (form.workflows ?? [])
      .filter(flow => flow.id === named || (!flow.away && inUniverse(form.universe, flow)))
      .map(flow => [flow.id, flow.title])
    const hint = () => node('p', 'meta', 'Leave out secrets and passwords.')
    const number = (name, label) => field(name, label, node('input'), {type: 'number', min: '0', inputMode: 'numeric'})
    const grant = []
    if (goals) {
      box.append(
        mentions(
          'brief',
          field('brief', 'What should Luma achieve?', node('textarea'), {
            rows: 3,
            maxLength: 12288,
            placeholder: 'Compare my meeting notes and identify open decisions.'
          })
        ),
        referenceBox(),
        hint(),
        machineField(),
        folded(
          'More options',
          field('evidence', 'What shows that it is reached', node('textarea'), {rows: 2}),
          flows.length ? select('workflow', 'Workflow', [['', 'None: ask Luma'], ...flows]) : null,
          number('calls', 'Budget: calls'),
          number('input', 'Budget: input tokens'),
          number('output', 'Budget: output tokens'),
          ...lines(TOKENS)
        )
      )
    } else {
      if (form.classic) box.append(commandBox(form.item.body.template.today))
      else {
        if (drawn && flows.length) box.append(select('what', 'What it starts', [['', 'A request to Luma'], ...flows]))
        if (!form.values.what)
          box.append(
            mentions(
              'text',
              field('text', 'What should Luma do?', node('textarea'), {
                rows: 2,
                maxLength: 12288,
                placeholder: 'Summarize this week’s notes and draft a short update.'
              })
            ),
            referenceBox(),
            hint()
          )
      }
      const times = group(
        'schedule-fields',
        group(null, field('first', 'Start on or after', node('input'), {type: 'datetime-local'})),
        group(null, select('cadence', 'Repeat', REPEATS))
      )
      if (form.values.cadence === 'interval')
        times.append(
          group(null, field('minutes', 'Minutes between runs', node('input'), {type: 'number', min: '5', max: '10080'}))
        )
      const zones = new Set([form.values.zone, localZone(), 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])
      const name = field('name', 'Schedule name', node('input'), {
        type: 'text',
        maxLength: 60,
        placeholder: 'Use the task title'
      })
      const zone = select(
        'zone',
        'Time zone',
        [...zones].map(id => [id, id === localZone() ? id + ' · Local' : id])
      )
      const asks = !form.classic && !form.values.what
      box.append(
        times,
        form.box,
        folded(
          asks ? `Run on ${machineName(form.values.machine)} · More options` : 'More options',
          asks ? machineField() : null,
          group('schedule-destination', group(null, name), group(null, zone)),
          form.classic
            ? null
            : select('missed', 'When a run was missed', [
                ['latest', 'Run the newest missed one'],
                ['skip', 'Skip it']
              ])
        )
      )
      if (form.item?.body.exact)
        grant.push(
          'Until now it runs its exact command without asking you. After this save it asks you before it does.'
        )
      if (form.item)
        grant.push(
          form.item.body.consent
            ? 'A save ends your consent: it is paused until you activate it again.'
            : 'It is saved paused. Nothing runs until you activate it.'
        )
    }
    if (grant.length) box.append(group('schedule-grant', ...lines(...grant)))
    if (!goals && !form.item && !form.copy) {
      fillYes()
      box.append(form.yes, node('p', 'meta', 'Save draft keeps it paused: nothing runs until you activate it.'))
    }
    if (form.error) {
      const problem = node('p', 'error', form.error)
      problem.setAttribute('role', 'alert')
      box.append(problem)
    }
    box.append(
      group(
        'row',
        button(
          'save',
          form.item ? 'Save changes' : form.copy ? 'Save copy' : goals ? 'Start goal' : 'Create schedule',
          // A copy is saved switched off.
          () => save(!form.item && !form.copy),
          'btn primary'
        ),
        form.item || form.copy ? null : button('draft', 'Save draft', () => save()),
        button('cancel', 'Cancel', () => {
          const item = form.item
          const back = item ? 'open:' + item.id : 'new'
          form = null
          const drawn = draw()
          if (item) reveal(drawn, item.id, back)
          else built.get(back)?.focus()
        })
      )
    )
    return box
  }

  // ------------------------------------------------------------ the dialog
  function showSheet(title, content) {
    if (!sheet) {
      const holder = node('div', 'pp-sheet')
      const close = shell.modal(holder, {title})
      const dialog = holder.closest?.('dialog')
      // Its own cross and Escape close it too. A close of the one before arrives late, while this one is open.
      const gone = () => {
        if (dialog.open || sheet?.holder !== holder) return
        sheet = null
        form = null
        asking = null
        draw()
      }
      dialog?.addEventListener('close', gone)
      sheet = {holder, close, dialog, gone, title}
    } else if (sheet.title !== title) {
      // Asked for again, the shell draws the same holder under its new name.
      sheet.close = shell.modal(sheet.holder, {title})
      sheet.title = title
    }
    sheet.holder.replaceChildren(content)
  }
  function hideSheet() {
    if (!sheet) return
    const held = sheet
    sheet = null
    held.dialog?.removeEventListener('close', held.gone)
    held.close()
  }

  // ------------------------------------------------------------ the page
  let rows = []
  const list = createList(shelf, {
    label: goals ? 'Your goals' : 'Your schedules',
    page: async () => ({items: rows, next: null}),
    key: entry => entry.id,
    row: entry => (entry.item ? (goals ? goalCard : scheduleCard)(entry.item) : node('h2', 'pp-kept', entry.title)),
    height: 160,
    empty: '',
    document
  })
  const fresh = () => openForm(null)
  function creation(made, key) {
    const press = made.lastElementChild
    keyed(press, key).disabled = busy
    return made
  }

  // The control that is to have the focus again, until the rows are drawn. In between the list may hold it on the row.
  let owed = null,
    turn = 0
  function draw() {
    if (disposed) return
    const active = document.activeElement,
      inside = active && (root.contains(active) || sheet?.holder.contains(active)),
      between =
        !active ||
        active === document.body ||
        !document.body.contains(active) ||
        active.classList?.contains('luma-row'),
      held = between ? owed : inside ? active.dataset?.key : null,
      mine = ++turn
    owed = held
    built = new Map()
    const here = items.filter(listed)
    const live = here.filter(item => !item.kept),
      kept = here.filter(item => item.kept)
    nameOpen()
    head.replaceChildren(...creation(libraryHeader(route, fresh, document), 'new').childNodes)
    if (!goals) {
      info.hidden = !here.length
      const running = live.filter(item => item.body.status === 'active').length
      info.replaceChildren(
        ...[live.length ? node('strong', null, running + ' active · ') : null, node('span', null, INFO)].filter(Boolean)
      )
    }
    body.replaceChildren(...(live.length ? [] : [creation(libraryBlank(route, fresh, document), 'first')]))
    // Rows of a removed device cannot be started, and stand apart under their own words. A new entry each time draws
    // the rows in view anew.
    rows = [
      ...live.map(item => ({id: item.id, item})),
      ...(kept.length ? [{id: 'kept', title: 'Kept from a removed device'}] : []),
      ...kept.map(item => ({id: item.id, item}))
    ]
    shelf.hidden = !rows.length
    const question = asking
    const about = question && items.find(item => item.id === question.id)
    if (parked) hideSheet()
    else if (form) showSheet(formTitle(), formBox())
    else if (about)
      showSheet(
        {activate: 'Turn it on?', remove: `Remove this ${one}?`, skip: 'Skip the next run?'}[
          question?.what ?? 'remove'
        ],
        confirmBox(about)
      )
    else hideSheet()
    // The form and a question stand outside the list, and take the focus at once.
    if (held && built.get(held)) built.get(held).focus()
    return list.refresh().then(() => {
      if (mine !== turn || disposed) return
      owed = null
      if (held) built.get(held)?.focus()
    })
  }
  // Brings the row of an item into view and into the page, and then the named control of it has the focus.
  function reveal(drawn, id, key) {
    return drawn.then(() => {
      if (disposed) return
      list.focus(id)
      built.get(key)?.focus()
    })
  }

  // A seed opens the new form with its text and references, and saves nothing. The shell hands the same one over at
  // every draw, so each is taken once.
  let taken = null
  function take(next) {
    if (next === taken) return false
    if (next?.open) {
      const item = items.find(row => row.id === next.open)
      const gone = 'That ' + one + ' is not here. It may have been deleted.'
      if (!item) {
        say(gone)
        return false
      }
      if (status.textContent === gone) say('')
      taken = next
      linked = item.id
      reveal(opened.has(item.id) ? draw() : toggle(item), item.id, 'open:' + item.id)
      return true
    }
    if (!next?.draft) return false
    taken = next
    openForm(null, next.draft)
    return true
  }

  async function begin() {
    const loading = loadingShell(host, {label: goals ? 'Loading goals' : 'Loading schedules', kind: 'list', document})
    try {
      items = await read()
    } catch (error) {
      if (!disposed)
        loading.fail(error.code === 'not_owner' ? 'Only the owner sees this page.' : 'This page did not load.', begin)
      return
    }
    if (disposed) return
    ready = true
    if (!take(seed)) draw()
    if (items.length) nameMachines()
    loading.ready(root)
    // What a seed opened stood in no page yet when it took the focus.
    if (form) built.get(focusKey())?.focus()
    else if (seed?.open) reveal(Promise.resolve(), seed.open, 'open:' + seed.open)
  }
  let ready = false
  begin()

  return {
    /** @param {unknown} [_state] @param {any} [next] */
    update(_state, next) {
      if (disposed) return
      if (next) seed = next
      const seeded = ready && take(next)
      const back = parked
      parked = false
      if (!back) return
      // Back to the same place: the rows that were open, and the control that had the focus.
      if (place && !seeded) built.get(place)?.focus()
      if (form || asking) draw()
      refresh()
    },
    park() {
      parked = true
      tell(null)
      const active = document.activeElement
      place = active && root.contains(active) ? (active.dataset?.key ?? null) : null
      hideSheet()
    },
    dispose() {
      if (disposed) return
      disposed = true
      tell(null)
      offUniverse()
      offName?.()
      hideSheet()
      list.dispose()
      for (const held of pickers.values()) held.handle.dispose()
      for (const held of cards.values()) held.handle.dispose()
      root.remove()
    }
  }
}
