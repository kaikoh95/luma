// @ts-check
// The page of goals and schedules of the new shell (Contract 5.18). The same file runs in the app and in the portal,
// once for each of the two routes. It reads through the door of Contract 5.18, 7 and saves with start and the action.
import {loadingShell} from './loading-shell.js'
import {scoped} from './provider-settings.js'
import {chip as referenceChip, picker as referencePicker} from './reference-card.js'
import {requestCard} from './request-card.js'
import {calendar, occurrences, wallTime} from './schedule-time.js'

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
  not_found: 'It is no longer there.',
  not_owner: 'Only the owner can do that.',
  budget_reached: 'Nothing is left of its budget.',
  coordinator_offline: 'Luma is not reachable right now.',
  closed: 'Luma is not reachable right now.'
}
const HISTORY = {ran: 'Ran', skipped: 'Skipped', missed: 'Missed', refused: 'Refused'}
const RUNS = {
  running: 'Running',
  waiting: 'Waits for you',
  done: 'Ready to accept',
  failed: 'Failed',
  blocked: 'Blocked',
  stopped: 'Stopped'
}
const GOALS = {planned: 'Not started', stopped: 'Stopped', accepted: 'Accepted', cancelled: 'Cancelled'}
const CADENCES = [
  ['once', 'Once'],
  ['interval', 'Every few minutes'],
  ['daily', 'Every day'],
  ['weekdays', 'Every weekday'],
  ['weekly', 'Every week']
]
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
  return {mount: (host, shell, seed) => mount(host, shell, options, seed)}
}

function addStyle(document) {
  if (document.querySelector('link[href="/plan-page.css"]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/plan-page.css'
  document.head.append(link)
}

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
  addStyle(document)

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
  const head = node('div', 'library-head'),
    heading = node('h1', null, goals ? 'Goals' : 'Schedules')
  head.append(heading)
  root.append(head, status, body)

  let disposed = false,
    parked = false,
    busy = false,
    place = null
  /** @type {any[]} */
  let items = []
  /** @type {any} */
  let form = null
  /** @type {{id: string, what: 'activate' | 'remove'} | null} */
  let asking = null
  const opened = new Set()
  // What an open row asked for: its next slots, the card it waits on and the level of its provider.
  const details = new Map()
  // A picker and a card keep their nodes from one draw to the next.
  const pickers = new Map(),
    cards = new Map()
  let built = new Map()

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
  function button(key, text, press, className = 'pp-button') {
    const made = keyed(node('button', className, text), key)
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
  const machineName = id =>
    shell.state()?.devices?.find(device => device.id === id)?.name ?? (id === 'mac' ? 'the coordinator' : id)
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
      : (item.marks.history.findLast(line => line.what === 'ran' && line.operation)?.operation ?? null)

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
  function start(action, input, base) {
    const sent = {action, input, key: uuid(), wait: 20, review: false}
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

  function close(id) {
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
    draw()
  }

  // ------------------------------------------------------------ parts of a row
  function holdBox(item) {
    if (!item.hold) return null
    const date = item.hold === 'restored' ? (restoredAt ?? backup()) : null
    const text =
      item.hold === 'restored'
        ? `${HOLDS.restored}${date ? ' of ' + when(date) : ''}. It waits until you have looked at it.`
        : (HOLDS[item.hold] ?? 'It waits for you.')
    const box = group('pp-hold', node('p', 'pp-line', 'On hold. ' + text))
    box.setAttribute('role', 'group')
    // Consent is given by activating, every other hold by a review of its own.
    if (item.hold === 'consent') box.append(button('activate:' + item.id, 'Activate', () => confirm(item, 'activate')))
    else
      box.append(
        button('review:' + item.id, 'Review', () =>
          change(item, {op: 'review', hold: item.hold}, 'Reviewed. It can run again.')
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
  function allowed(item) {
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
      levelLine(details.get(item.id)?.level),
      'It can use everything Luma can use now, with the providers that are allowed now. When that changes, it waits for you again.',
      exact
        ? 'It keeps running its exact command without asking you.'
        : 'A step that needs you still waits for your answer.'
    )
  }
  function confirm(item, what) {
    asking = {id: item.id, what}
    draw()
    built.get((what === 'activate' ? 'on:' : 'remove-yes:') + item.id)?.focus()
  }
  const activate = item =>
    act(
      () => start('workflows.activate', {schedule: item.id, on: true}, item.revision),
      'It is on. Nothing runs for the time before now.'
    )
  function confirmBox(item) {
    if (!asking || asking.id !== item.id) return null
    const {what} = asking
    const cancel = button('cancel:' + item.id, 'Cancel', () => {
      asking = null
      draw()
    })
    const box =
      what === 'activate'
        ? group(
            'pp-confirm',
            node('h3', null, 'Turn it on?'),
            ...allowed(item),
            button('on:' + item.id, 'Turn on', () => {
              asking = null
              return activate(item)
            }),
            cancel
          )
        : group(
            'pp-confirm',
            node('p', 'pp-line', `Delete this ${one}? Its earlier runs stay.`),
            button('remove-yes:' + item.id, 'Delete', () => {
              asking = null
              return change(item, {op: 'remove'}, 'Deleted.')
            }),
            cancel
          )
    box.setAttribute('role', 'group')
    return box
  }

  function ceilingBox(item) {
    const {ceiling, exact} = item.body
    const out = []
    if (ceiling) {
      const box = group('pp-ceiling', node('p', 'pp-line', 'Uses what it could use before the update.'))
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
    if (exact) out.push(node('p', 'pp-line pp-exact', 'Runs this exact command without asking you.'))
    return out
  }

  function slotList(item, found, notes, title) {
    const {timing, status} = item.body
    const cancelled = new Set((item.marks?.cancelled ?? []).map(slot => Date.parse(slot)))
    const list = node('ul', 'pp-slots')
    for (const slot of found) {
      const row = node('li')
      const note = notes.find(one => one.slot === slot)
      row.append(node('span', 'pp-time', when(slot, timing.timeZone)))
      if (note)
        row.append(
          node(
            'span',
            'pp-note',
            note.change === 'forward'
              ? `The clocks go forward that day, so it runs at ${note.wall}.`
              : `${note.wall} comes twice that day. It runs the first time.`
          )
        )
      if (!item.id || item.kept) {
        // A preview in the form, or a row that cannot be started.
      } else if (cancelled.has(Date.parse(slot)))
        row.append(
          node('span', 'pp-note', 'Skipped.'),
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

  // ------------------------------------------------------------ a schedule
  function scheduleBody(item) {
    const {status, template, removed} = item.body
    const detail = details.get(item.id)
    const classic = template.action === 'classic'
    const out = []
    if (item.kept) {
      out.push(
        ...lines(
          `Kept from ${machineName(removed.device)}, which was removed on ${when(removed.at)}. It cannot be started.`
        ),
        ...ceilingBox(item),
        history(item)
      )
      return out
    }
    out.push(holdBox(item), confirmBox(item), ...ceilingBox(item), cardsOf(item))
    if (detail?.slots)
      out.push(slotList(item, detail.slots, detail.notes, status === 'active' ? 'Next runs' : 'Would run'))
    out.push(history(item), picker(item))
    const acts = group('pp-acts')
    if (status === 'active')
      acts.append(
        button('pause:' + item.id, 'Pause', () =>
          act(() => start('workflows.activate', {schedule: item.id, on: false}, item.revision), 'Paused.')
        )
      )
    else if (!item.hold) acts.append(button('activate:' + item.id, 'Activate', () => confirm(item, 'activate')))
    if (!classic && !item.hold)
      acts.append(
        button('now:' + item.id, 'Run now', () =>
          act(() => ask('workflows.now', {schedule: item.id, key: uuid()}), 'Started. It moves no planned run.')
        )
      )
    acts.append(button('edit:' + item.id, 'Edit', () => openForm(item)))
    acts.append(button('remove:' + item.id, 'Delete', () => confirm(item, 'remove')))
    out.push(acts)
    return out
  }
  function scheduleHead(item) {
    const {status, timing} = item.body
    const state = item.kept
      ? 'Kept'
      : item.hold
        ? 'On hold'
        : status === 'active'
          ? 'Active'
          : status === 'done'
            ? 'No further runs'
            : 'Paused'
    const next = item.next ? 'Next ' + when(item.next, timing.timeZone) : cadenceOf(timing)
    return [state, next]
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

  function goalBody(item) {
    const {status, budget, evidence, deadline, removed, classic} = item.body
    const {attempts, left} = item.state
    const last = attempts.at(-1) ?? null
    const out = lines(item.body.brief, evidence && 'Evidence asked for: ' + evidence)
    if (item.kept)
      out.push(
        ...lines(
          `Kept from ${machineName(removed.device)}, which was removed on ${when(removed.at)}. It cannot be started.`
        )
      )
    else out.push(holdBox(item), confirmBox(item), cardsOf(item))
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
          node('span', 'pp-note', `${RUNS[attempt.state] ?? attempt.state}. Used ${figures(attempt.spent)}.`)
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
        row.append(attempt.evidence.length ? proof : node('span', 'pp-note', 'No evidence yet.'))
        row.append(...[openChat(item, attempt)].filter(Boolean))
        list.append(row)
      }
      out.push(group('pp-evidence', node('h3', null, 'Attempts and their evidence'), list))
    }
    if (item.kept) return out
    out.push(picker(item))
    const acts = group('pp-acts')
    const go = (op, done) => act(() => ask('workflows.goal', {goal: item.id, op}), done)
    const idle = !last || final(last.state)
    if (status === 'planned' && !item.hold)
      acts.append(button('start:' + item.id, 'Start', () => go('start', 'Started.')))
    if (status === 'active' && !idle)
      acts.append(
        button('stop:' + item.id, 'Stop', () =>
          act(async () => {
            const result = await start('goals.change', {goal: item.id, op: 'stop'}, item.revision)
            if (!refused(result)) await ask('stop', {operation: last.operation})
            return result
          }, 'Stopped.')
        )
      )
    if ((status === 'stopped' || (status === 'active' && idle && last)) && !item.hold)
      acts.append(button('resume:' + item.id, 'Resume', () => go('resume', 'A new attempt has started.')))
    if (['active', 'stopped'].includes(status) && idle)
      acts.append(button('accept:' + item.id, 'Accept', () => change(item, {op: 'accept'}, 'Accepted.')))
    if (['planned', 'active', 'stopped'].includes(status)) {
      if (!classic) acts.append(button('edit:' + item.id, 'Edit', () => openForm(item)))
      acts.append(button('end:' + item.id, 'Cancel this goal', () => change(item, {op: 'cancel'}, 'Cancelled.')))
    } else acts.append(button('remove:' + item.id, 'Delete', () => confirm(item, 'remove')))
    out.push(acts)
    return out
  }
  function goalHead(item) {
    const {status} = item.body
    const last = item.state.attempts.at(-1)
    const state = item.kept
      ? 'Kept'
      : item.hold
        ? 'On hold'
        : status === 'active'
          ? (RUNS[last?.state] ?? 'Active')
          : GOALS[status]
    return [state, item.state.attempts.length ? `Attempt ${item.state.attempts.length}` : null]
  }

  // ------------------------------------------------------------ the form
  function field(name, label, made, more = {}) {
    const wrap = node('label', 'pp-field')
    keyed(made, 'f:' + name)
    Object.assign(made, more)
    made.value = form.values[name] ?? ''
    const keep = () => {
      form.values[name] = made.value
    }
    made.addEventListener('input', keep)
    made.addEventListener('change', () => {
      keep()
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

  /** @param {any} item @param {any} [draft] */
  function openForm(item, draft = null) {
    const was = item?.body ?? null
    const stored = goals ? was?.references : was?.template.input?.references
    form = {
      item: item ?? null,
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
      picker: null
    }
    if (goals)
      form.values = {
        brief: was?.brief ?? draft?.text ?? '',
        machine: was?.machine ?? 'mac',
        evidence: was?.evidence ?? '',
        calls: was?.budget?.calls ?? '',
        input: was?.budget?.input ?? '',
        output: was?.budget?.output ?? '',
        workflow: was?.automation?.id ?? ''
      }
    else {
      const zone = was?.timing.timeZone ?? ownZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
      form.values = {
        name: item?.title ?? '',
        what: was?.template.action === 'automations.run' ? was.template.input.automation : '',
        text: was?.template.action === 'luma.ask' ? was.template.input.text : (draft?.text ?? ''),
        machine: was?.template.input?.machine ?? 'mac',
        cadence: was?.timing.cadence ?? 'daily',
        first: was ? wallTime(was.timing.firstAt, zone) : '',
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
      readMachines(form)
      nameReferences(form)
    }
    draw()
    built.get(goals ? 'f:brief' : 'f:name')?.focus()
  }

  // The machines of the message box of the chat, with this computer first. A new one is set to the first.
  function readMachines(held) {
    const before = held.values.machine
    ask('providers.list', {})
      .then(({machines, own}) => {
        if (disposed || form !== held) return
        held.machines = [...machines].sort((a, b) => Number(b.id === own) - Number(a.id === own))
        if (!held.item && held.values.machine === before && held.machines.length)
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
      held.add = button('ref-add', 'Add reference', () => {
        held.mention = null
        held.picker.open('')
      })
      held.picker = makePicker({
        client: shell.engine,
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

  async function preview() {
    try {
      const timing = timingOf()
      const found = await ask('workflows.slots', {timing, count: 5})
      if (!form) return
      form.preview = {timing, ...found}
      form.error = null
    } catch (error) {
      if (!form) return
      form.preview = null
      form.error = error.code
        ? 'Luma cannot work out these times. Check the first run and the time zone.'
        : error.message
    }
    draw()
  }
  async function save() {
    let input
    try {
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
        ? 'Saved. It starts when you press Start.'
        : 'Saved. It is paused until you activate it.'
    const sent = item ? {[one]: item.id, op: 'edit', ...input} : {op: 'create', ...input}
    const held = form
    form = null
    const ok = await act(() => start(goals ? 'goals.change' : 'schedules.change', sent, item?.revision ?? null), done)
    // What was written stays in the form where Luma did not take it.
    if (!ok && !disposed) {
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

  function formBox() {
    const box = node('form', 'pp-form')
    box.setAttribute('aria-label', form.item ? `Edit this ${one}` : `New ${one}`)
    box.addEventListener('submit', event => {
      event.preventDefault()
      save()
    })
    box.append(node('h2', null, form.item ? `Edit this ${one}` : `New ${one}`))
    const flows = (form.workflows ?? []).map(flow => [flow.id, flow.title])
    if (goals) {
      box.append(
        mentions('brief', field('brief', 'What should be reached', node('textarea'), {rows: 4, maxLength: 12288})),
        field('evidence', 'What shows that it is reached', node('textarea'), {rows: 2}),
        field('calls', 'Budget: calls', node('input'), {type: 'number', min: '0', inputMode: 'numeric'}),
        field('input', 'Budget: input tokens', node('input'), {type: 'number', min: '0', inputMode: 'numeric'}),
        field('output', 'Budget: output tokens', node('input'), {type: 'number', min: '0', inputMode: 'numeric'}),
        ...lines(TOKENS),
        machineField(),
        referenceBox()
      )
      if (flows.length) box.append(select('workflow', 'Workflow', [['', 'None: ask Luma'], ...flows]))
    } else {
      box.append(field('name', 'Name', node('input'), {type: 'text', maxLength: 60}))
      if (form.classic) box.append(commandBox(form.item.body.template.today))
      else {
        if (drawn && flows.length) box.append(select('what', 'What it starts', [['', 'A request to Luma'], ...flows]))
        if (!form.values.what)
          box.append(
            mentions('text', field('text', 'What Luma is asked', node('textarea'), {rows: 4, maxLength: 12288})),
            machineField(),
            referenceBox()
          )
      }
      box.append(
        select('cadence', 'Repeats', CADENCES),
        field('first', 'First run', node('input'), {type: 'datetime-local'}),
        field('zone', 'Time zone', node('input'), {type: 'text', maxLength: 80})
      )
      if (form.values.cadence === 'interval')
        box.append(field('minutes', 'Minutes between runs', node('input'), {type: 'number', min: '5', max: '10080'}))
      if (!form.classic)
        box.append(
          select('missed', 'When a run was missed', [
            ['latest', 'Run the newest missed one'],
            ['skip', 'Skip it']
          ])
        )
      box.append(button('preview', 'Show the next runs', preview))
      if (form.preview)
        box.append(slotList({body: {timing: form.preview.timing}}, form.preview.slots, form.preview.notes, 'Would run'))
      if (form.item?.body.exact)
        box.append(
          ...lines(
            'Until now it runs its exact command without asking you. After this save it asks you before it does.'
          )
        )
      box.append(
        ...lines(
          form.item?.body.consent
            ? 'A save ends your consent: it is paused until you activate it again.'
            : 'It is saved paused. Nothing runs until you activate it.'
        )
      )
    }
    if (form.error) {
      const problem = node('p', 'pp-problem', form.error)
      problem.setAttribute('role', 'alert')
      box.append(problem)
    }
    box.append(
      group(
        'pp-acts',
        button('save', 'Save', save),
        button('cancel', 'Cancel', () => {
          const back = form.item ? 'open:' + form.item.id : 'new'
          form = null
          draw()
          built.get(back)?.focus()
        })
      )
    )
    return box
  }

  // ------------------------------------------------------------ the page
  function rowOf(item) {
    const open = opened.has(item.id)
    const row = node('li', 'pp-row')
    const [state, sub] = goals ? goalHead(item) : scheduleHead(item)
    const head = button('open:' + item.id, null, () => toggle(item), 'pp-head')
    head.disabled = false
    head.setAttribute('aria-expanded', String(open))
    head.append(
      node('strong', null, item.title || `Untitled ${one}`),
      node('span', 'pp-state', state),
      node('span', 'pp-sub', sub)
    )
    row.append(head)
    if (open) row.append(group('pp-open', ...(goals ? goalBody(item) : scheduleBody(item))))
    return row
  }
  function listOf(title, found) {
    const list = node('ul', 'pp-list')
    list.append(...found.map(rowOf))
    const made = node('section', 'pp-section')
    made.setAttribute('aria-label', title)
    made.append(node('h2', null, title), list)
    return made
  }

  function draw() {
    if (disposed) return
    const active = document.activeElement,
      held = active && root.contains(active) ? active.dataset?.key : null
    built = new Map()
    const live = items.filter(item => !item.kept),
      kept = items.filter(item => item.kept)
    const out = []
    // The button stands at the right of the heading, and goes while the form is open.
    const create = form
      ? null
      : button('new', goals ? 'New goal' : 'New schedule', () => openForm(null), 'library-create')
    head.replaceChildren(...[heading, create].filter(Boolean))
    if (form) out.push(formBox())
    out.push(
      live.length
        ? listOf(goals ? 'Your goals' : 'Your schedules', live)
        : node('p', 'pp-line', goals ? 'No goals yet.' : 'No schedules yet.')
    )
    // Rows of a removed device cannot be started, and stand apart.
    if (kept.length) out.push(listOf('Kept from a removed device', kept))
    body.replaceChildren(...out)
    if (held) built.get(held)?.focus()
  }

  // A seed opens the new form with its text and references, and saves nothing. The shell hands the same one over at
  // every draw, so each is taken once.
  let taken = null
  function take(next) {
    if (!next?.draft || next === taken) return false
    taken = next
    openForm(null, next.draft)
    return true
  }

  async function begin() {
    const loading = loadingShell(host, {label: goals ? 'Loading goals' : 'Loading schedules', rows: 4, document, clock})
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
    loading.ready(root)
    // The form of a seed stood in no page yet when it took the focus.
    if (form) built.get(goals ? 'f:brief' : 'f:name')?.focus()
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
      refresh()
    },
    park() {
      parked = true
      const active = document.activeElement
      place = active && root.contains(active) ? (active.dataset?.key ?? null) : null
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const held of pickers.values()) held.handle.dispose()
      for (const held of cards.values()) held.handle.dispose()
      root.remove()
    }
  }
}
