// @ts-check
// The workflow page of the new shell (Contract 5.18, 4 and 7, over Contract 5.2). The same file runs in the app and
// in the portal: the library, the canvas, the check, who drafted a revision with every instruction, and the steps
// of a run with their results. Save, Run and Schedule are three buttons, and none does the work of another.
import {createList, styles as listStyles} from './list-window.js'
import {exportControls} from './diagram-export.js'
import {loadingShell, sheets} from './loading-shell.js'
import {diagramDevices} from './references.js'
import {authorName, requestCard} from './request-card.js'
import {searchField} from './search-field.js'
import {libraryBlank, libraryHeader, rowMenu} from './sidebar.js'
import {firstOf, followUniverse, sendable} from './universe-now.js'
import {moveItem, openTransfer, why, words} from './universe-move.js'
import {workflowCanvas} from './workflow-canvas.js'
import {workflowPlan, workflowTarget} from './workflow-plan.js'

// The guess for a card. The list measures each one.
const ROW_HEIGHT = 164,
  PAGE = 25
const STATES = {
  running: 'Running',
  waiting: 'Waiting for you',
  reported: 'Done',
  verified: 'Done',
  done: 'Done',
  blocked: 'Blocked',
  stopped: 'Stopped',
  failed: 'Failed',
  unknown: 'Unknown'
}
const SAYS = {
  stale_revision: 'This workflow was changed somewhere else.',
  not_found: 'This workflow is no longer there.',
  expired: 'This draft has expired.',
  limit_reached: 'A limit is reached. Remove a workflow or wait for a run to end.',
  needs_person: 'Open Luma on the coordinator to approve.',
  unsupported: 'Luma cannot do this here.',
  coordinator_offline: 'Luma cannot be reached.',
  unreachable: 'Luma cannot be reached.',
  closed: 'Luma cannot be reached.'
}
const FIELDS = {
  name: 'Give this workflow a name that no other workflow has, of 60 characters at most.',
  prompt: 'Shorten the instructions.',
  drawn: 'This drawing cannot be saved.'
}
/** @param {any} error */
const sayOf = error => SAYS[error?.code] ?? 'That did not work. Try again.'
const stateWord = state => (state == null ? 'Not started' : (STATES[state] ?? state))

const NAMES = {
  human: 'Human',
  luma: 'Luma intelligence',
  result: 'Result',
  phase: 'Phase',
  rectangle: 'Rectangle',
  circle: 'Circle',
  ellipse: 'Ellipse',
  diamond: 'Diamond',
  text: 'Text box'
}

export async function load(options = {}) {
  return {mount: (host, shell, seed) => mount(host, shell, seed, options), styles}
}

// The page's own style, that of the canvas where today's page has not brought it, and that of its list.
const styles = ['/workflows.css', '/workflow-canvas.css', '/workflow-page.css', ...listStyles]

// The drawing of a draft's steps in one column, as hub/workflow-definition.js draws it (drawnFrom): the canvas shows
// what a save of the draft alone would store.
function drawnOf(steps) {
  const nodes = []
  const add = (id, kind, text, fields) => nodes.push({id, kind, x: 0, y: nodes.length * 160, text, ...fields})
  add('start', 'human', '')
  add('luma', 'luma', '')
  let at = 'mac'
  steps.forEach(({title, instructions, machine, provider}, i) => {
    if (machine !== at) {
      at = machine
      if (at === 'mac') add('to' + i, 'luma', '')
      else add('to' + i, 'machine', at, {machineId: at})
    }
    const written = !!instructions.trim()
    add('step' + i, written ? 'rectangle' : 'phase', title, {
      ...(written ? {instructions} : {}),
      choice: {id: provider}
    })
  })
  add('end', 'result', '')
  return {nodes, edges: nodes.slice(1).map((n, i) => ({id: 'e' + i, from: nodes[i].id, to: n.id, label: ''}))}
}

/**
 * @param {any} host
 * @param {any} shell SHELL of Contract 5.2
 * @param {{id?: string} | null} [seed] the workflow or the draft to open
 * @param {{uuid?: () => string, clock?: any, picker?: (options: any) => Promise<any>}} [options] picker is the
 *   dialog of AI settings for one step, that of
 *   web/provider-settings.js where none is given
 */
export function mount(host, shell, seed, {uuid = () => globalThis.crypto.randomUUID(), clock, picker} = {}) {
  const document = host.ownerDocument
  void sheets(document, styles)
  const timed = clock ? {clock} : {}

  const node = (tag, className, text) => {
    const made = document.createElement(tag)
    if (className) made.className = className
    if (text != null) made.textContent = text
    return made
  }
  const button = (text, press, className) => {
    const made = node('button', className, text)
    made.type = 'button'
    made.addEventListener('click', press)
    return made
  }
  const closing = new AbortController()
  /** @param {string} entry @param {any} input @param {AbortSignal} [signal] */
  function call(entry, input, signal = closing.signal) {
    const client = shell.engine
    if (!client) return Promise.reject(Object.assign(Error('closed'), {code: 'closed'}))
    return client.call(entry, input, {signal})
  }
  const chosen = () => shell.universe?.id() ?? null
  // The label names the Universe of the workflow whose dialog is open.
  let told = /** @type {string | null} */ (null)
  function tell(universe) {
    if (universe === told) return
    told = universe
    shell.universe?.show(universe)
  }
  // The dialog of a workflow names its Universe. One that names none is the first one's.
  const homeOf = view => ('universe' in view ? (view.universe ?? firstOf(shell)) : null)
  // The list of the chosen Universe. On its first page, what names a deleted Universe follows, so that it stays.
  async function listOf(input, signal) {
    const universe = chosen()
    if (!universe) return call('workflows.list', input, signal)
    const first = input.cursor == null
    const [found, away] = await Promise.all([
      call('workflows.list', {...input, universe}, signal),
      first ? call('workflows.list', {...input, universe: 'away'}, signal).catch(() => null) : null
    ])
    return away?.items.length ? {...found, items: [...found.items, ...away.items]} : found
  }
  // An action of the registry, with one key for one press.
  const start = (action, input, more = {}) => call('start', {action, input, key: uuid(), ...more})
  const devices = () => diagramDevices(shell.state())
  // The devices of the shell do not hold every ID that a run names, so a run asks for the machines too.
  const names = new Map()
  let listed = false
  async function nameMachines() {
    const {machines} = await call('providers.list', {})
    for (const machine of machines) names.set(machine.id, machine.name)
    listed = true
  }
  const machineName = id =>
    id == null
      ? null
      : (devices().find(d => d.id === id)?.name ??
        names.get(id) ??
        (id === 'mac' ? 'Luma' : listed ? 'a computer that was removed' : 'another computer'))

  const root = node('div', 'workflow-page')
  const offline = node('p', 'wp-offline', 'Luma is offline. Saving and running wait until it is back.')
  offline.setAttribute('role', 'status')
  const pane = node('div', 'wp-pane')
  root.append(offline, pane)
  host.append(root)

  /** @type {any} */
  let library = null,
    // The dialog that stands open: the editor of a workflow, a run or the question before a removal.
    /** @type {any} */
    modal = null
  let disposed = false,
    // The dialog and the list are read side by side, so each counts its own turns.
    turns = 0,
    loads = 0,
    wanted = seed?.id ?? null,
    // The shell hands the same seed over at every draw. Each is followed once, so that a closed dialog stays closed.
    taken = seed ?? null
  // Editors that Escape paused with changes in them. Cancel and Save drop theirs.
  const paused = new Map()
  // What a card shows of its workflow, by identity and revision.
  const reads = new Map()
  const online = () => shell.online() !== false && !!shell.engine
  offline.hidden = online()

  // ---------------------------------------------------------------- the dialog
  // What a dialog of the page holds. The nodes outlive the frame, so that a paused or parked editor comes back as it
  // was. side stands at the start of the footer, actions at its end.
  function sheet(title, size = 'medium') {
    /** @type {any} */
    const view = {title, size, body: node('div', 'wf-edit wf-form-body'), side: [], actions: [], sheet: null}
    return view
  }
  // A button of the footer of the shared frame.
  const act = (text, press, kind = '') => button(text, press, ('luma-modal-action ' + kind).trim())
  // Stands the nodes of a dialog in the shared frame. Escape, the cross and a click outside ask escape().
  function stand(next) {
    const made = /** @type {any} */ (window).LumaModal.open({
      title: next.title,
      size: next.size,
      leave: () => {
        next.escape()
        return false
      }
    })
    next.sheet = made
    tell(homeOf(next))
    made.dialog.addEventListener('keydown', event => event.stopPropagation())
    for (const one of next.side) one.dataset.side = ''
    made.footer.append(...next.side, ...next.actions)
    made.body.append(next.body)
    next.body.prepend(offline)
  }
  function show(next) {
    drop()
    modal = next
    stand(next)
  }
  // Takes the dialog off the page. What it holds is disposed unless it is kept.
  function drop(keep = false) {
    const was = modal
    if (!was) return
    modal = null
    tell(null)
    pane.before(offline)
    was.sheet.close()
    if (!keep) was.dispose()
  }
  function close(focus) {
    drop()
    wanted = null
    if (focus) library?.list.focus(focus)
  }

  // ---------------------------------------------------------------- the library
  function makeLibrary(first) {
    const element = node('section', 'wp-library wf-library')
    const create = () => openOne(null)
    const head = libraryHeader('workflows', create, document)
    const hint = node('p', 'library-info', 'Connect phases to machines, then run the workflow.')
    const blank = libraryBlank('workflows', create, document)
    blank.classList.add('wf-empty')
    const filled = node('div', 'wp-filled')
    const box = node('div', 'wp-shelf')
    const note = node('p', 'wp-unread')
    note.setAttribute('role', 'alert')
    let given = first
    // What Luma proposes: a draft to open, or to say no to. Nothing of it runs.
    const offered = node('div', 'wf-suggested')
    const suggest = (drafts = []) => {
      offered.replaceChildren(
        ...drafts.map(one => {
          const row = node('p', 'library-info')
          row.append(
            node('strong', null, 'Suggested by Luma'),
            node('span', null, ' ' + one.title + (one.change ? ' (a change)' : '') + ' '),
            button('Open', () => openOne(one.id), 'btn'),
            button(
              'No',
              async () => {
                await shell.today('universe', {op: 'proposal-no', draft: one.id}).catch(() => {})
                if (!disposed) row.remove()
              },
              'btn'
            )
          )
          return row
        })
      )
    }
    const fill = found => {
      suggest(found.suggested)
      const none = !found.items.length && found.next == null && !found.suggested
      blank.hidden = !none
      hint.hidden = filled.hidden = none
    }
    fill(first)
    const list = createList(box, {
      label: 'Workflows',
      height: ROW_HEIGHT,
      empty: 'No workflows match.',
      document,
      key: item => item.id,
      async page({cursor, query, signal}) {
        // The first page came with the loading state.
        if (given && cursor == null && !query) {
          const found = given
          given = null
          return found
        }
        given = null
        try {
          const found = await listOf({limit: PAGE, ...(cursor != null && {cursor}), ...(query && {query})}, signal)
          note.replaceChildren()
          if (cursor == null && !query) fill(found)
          return found
        } catch (error) {
          if (!signal.aborted && !disposed)
            note.replaceChildren(
              'Workflows did not load. ',
              button('Try again', () => list.refresh(), 'btn')
            )
          throw error
        }
      },
      row: card
    })
    // Enter on a row opens its workflow.
    box.addEventListener('keydown', event => {
      const at = event.target
      if (event.key !== 'Enter' || !at.classList?.contains('luma-row')) return
      event.preventDefault()
      at.querySelector('[data-edit]')?.click()
    })
    const field = searchField({
      label: 'Search workflows',
      search: query => list.search(query).catch(() => {}),
      show: () => {},
      ...timed,
      document
    })
    filled.append(field.element, note, box)
    element.append(head, hint, offered, blank, filled, recordings())
    return {
      element,
      list,
      // Another Universe: what was proposed and what the list holds are of the one before.
      renew() {
        given = null
        suggest([])
        return list.search(field.value())
      },
      top: () => list.search(field.value()),
      dispose() {
        field.dispose()
        list.dispose()
      }
    }
  }

  // What Beam recorded before it went: to be read, and only there where there is something.
  function recordings() {
    const kept = node('section', 'wp-recordings')
    kept.hidden = true
    const said = step =>
      step.op === 'visit' ? 'Open ' + step.url : step.op === 'click' ? 'Press ' + step.label : step.label
    call('workflows.recordings', {})
      .then(found => {
        if (disposed || !found.recordings.length) return
        kept.append(node('p', 'library-info', 'Recordings from Beam. Luma can no longer replay them.'))
        for (const one of found.recordings) {
          const detail = node('details')
          const steps = node('ol')
          steps.append(...one.steps.map(step => node('li', null, said(step))))
          const name = node('summary', null, one.name)
          name.dir = 'auto'
          detail.append(name, steps)
          kept.append(detail)
        }
        kept.hidden = false
      })
      .catch(() => {})
    return kept
  }

  // The route of a drawing: in one line on a card, and with every word in the dialog of a run.
  function routeOf(plan, full = false) {
    const route = node('ol', full ? 'wf-route wf-full' : 'wf-route')
    route.setAttribute('aria-label', 'Workflow steps')
    let phase = 0
    plan.route.forEach((step, index) => {
      const device = devices().find(d => d.id === step.machineId)
      const title =
        step.kind === 'machine'
          ? (device?.name ?? step.text)
          : step.kind === 'phase'
            ? 'Phase ' + ++phase
            : NAMES[step.kind]
      const item = node('li', 'wf-node wf-' + step.kind)
      if (full) {
        if (step.label) item.append(node('small', null, step.label))
        if (step.incoming?.instructions)
          item.append(node('small', 'wf-handoff', 'Handoff · ' + step.incoming.instructions))
        item.append(node('small', 'wf-position', 'Node #' + (index + 1)))
      }
      item.append(node('strong', null, title))
      if (step.kind === 'machine' && !device?.online)
        item.append(node('small', 'wf-offline', device ? 'Offline' : 'Unavailable'))
      if (full) {
        if (step.kind !== 'machine' && step.text) item.append(node('span', null, step.text))
        if (step.instructions) item.append(node('span', 'wf-instructions', step.instructions))
      }
      route.append(item)
    })
    return route
  }
  // A drawing that the rules refuse has no route. Its dialog says why.
  function planOf(graph) {
    try {
      return graph ? workflowPlan(graph) : null
    } catch {
      return null
    }
  }
  const exportsOf = held =>
    exportControls(
      () => ({kind: 'workflow', name: held.name, brief: held.prompt, graph: held.graph, devices: devices()}),
      document
    )
  function readCard(item) {
    const held = reads.get(item.id)
    if (held && held.revision === item.revision) return held.found
    const found = readSaved(item.id)
    reads.set(item.id, {revision: item.revision, found})
    found.catch(() => reads.delete(item.id))
    return found
  }
  const forget = id => {
    reads.delete(id)
    void library?.list.refresh().catch(() => {})
  }

  function card(item) {
    const article = node('article')
    article.dataset.workflow = item.id
    const title = node('h3', null, item.title)
    title.dir = 'auto'
    const shown = node('div', 'wp-shown')
    const controls = node('div', 'wf-actions')
    const edit = button('Edit', () => openOne(item.id), 'btn')
    edit.dataset.edit = ''
    const remove = button('Remove', () => askRemove(item), 'btn danger wf-remove')
    remove.dataset.online = ''
    remove.disabled = !online()
    controls.append(edit, remove)
    const transfer = transferMenu(item)
    if (transfer) controls.append(transfer)
    article.append(title)
    if (item.draftedBy) article.append(node('small', 'wp-note', 'Drafted by ' + authorName(item.draftedBy)))
    if (item.away) article.append(node('p', 'wp-note', 'Its Universe is deleted'))
    article.append(shown, controls)
    readCard(item).then(
      held => {
        if (disposed) return
        const instructions = held.mode === 'instructions'
        const plan = instructions ? null : planOf(held.graph)
        if (plan) shown.append(routeOf(plan))
        if (held.prompt) {
          const detail = node('details')
          const body = node('p', null, held.prompt)
          body.dir = 'auto'
          detail.append(node('summary', null, 'View instructions'), body)
          shown.append(detail)
        }
        if (held.runs.length) shown.append(runList(held))
        // Instructions have no steps to run: they go into the message box of a new chat, not sent.
        const run = instructions
          ? button('Use in chat', () => shell.go('new', {text: held.prompt}), 'btn primary')
          : button('Run workflow', () => openRun(held), 'btn primary')
        // A workflow that Luma cannot run says why, and does not start.
        const refused = held.check?.refused
        // One whose Universe is deleted does not run. Instructions stay to be used.
        if (item.away && !instructions) {
          if (refused) shown.append(node('p', 'wp-refused wf-offline', refused))
        } else if (refused) shown.append(node('p', 'wp-refused wf-offline', refused))
        else run.dataset.online = ''
        run.disabled = !!refused || !online()
        const later = text =>
          button(
            text,
            () => {
              const page = text === 'New goal' ? 'goals' : 'schedules'
              if (instructions) shell.go(page, {draft: {text: held.prompt}})
              else shell.go(page)
            },
            'btn'
          )
        controls.prepend(
          ...(item.away && !instructions ? [] : [run]),
          ...(instructions ? [later('New goal')] : []),
          later('Schedule')
        )
        // Remove stays the last of the row, at its right end.
        if (!instructions && held.graph) remove.before(exportsOf(held))
      },
      () => shown.append(node('p', 'wf-offline', 'This workflow did not load.'))
    )
    return article
  }

  // ---------------------------------------------------------------- to another Universe
  // The goals and schedules that run this workflow, in any Universe.
  async function usersOf(id) {
    const found = []
    for (const [kind, entry] of [
      ['goal', 'workflows.goals'],
      ['schedule', 'workflows.schedules']
    ]) {
      let cursor = /** @type {string | null} */ (null)
      do {
        const got = await call(entry, {limit: PAGE, ...(cursor != null && {cursor})})
        for (const row of got.items) {
          const runs = kind === 'goal' ? row.body.automation : row.body.template?.input?.automation
          if ((kind === 'goal' ? runs?.id : runs) === id) found.push({kind, row})
        }
        cursor = got.next
      } while (cursor)
    }
    return found
  }

  async function moveWorkflow(item, from) {
    let users
    try {
      users = await usersOf(item.id)
    } catch (error) {
      return shell.toast(why(error?.code), true)
    }
    const named = users.map(one => one.kind + ' “' + (one.row.title || 'Untitled') + '”')
    openTransfer({
      shell,
      verb: 'Move',
      name: item.title,
      home: item.universe,
      from,
      document,
      lines: users.length ? ['Used by ' + named.join(', ') + '.'] : [],
      take: users.length ? 'Take ' + (users.length === 1 ? 'it' : 'them') + ' along' : null,
      async run(to, along) {
        const {row} = await call('workflows.read', {automation: item.id})
        const failed = await moveItem(shell, 'automation', item.id, row.revision, to)
        if (failed) return failed
        let left = 0
        for (const one of along ? users : [])
          if (await moveItem(shell, one.kind, one.row.id, one.row.revision, to)) left++
        if (left) shell.toast(left + ' of its goals and schedules did not move.', true)
      },
      done: () => void library?.renew().catch(() => {})
    })
  }

  // A workflow is saved anew, as it stands.
  function copyWorkflow(item, from) {
    openTransfer({
      shell,
      verb: 'Copy',
      name: item.title,
      home: item.universe,
      from,
      document,
      async run(to) {
        const held = await readSaved(item.id)
        const universe = sendable(shell, to)
        if (!universe) return why('invalid_input')
        const input = {name: held.name, prompt: held.prompt.trim()}
        if (held.mode !== 'instructions') input.drawn = JSON.stringify(held.graph ?? drawnOf(held.steps))
        const result = await start('workflows.save', input, {base: null, universe})
        if (result.problem) return sayOf({code: result.problem})
      },
      done: () => void library?.renew().catch(() => {})
    })
  }

  function transferMenu(item) {
    const to = words(shell, item.universe)
    if (!to) return null
    /** @type {any} */
    let made = null
    const choice = (word, run) =>
      button(word, () => {
        made.shut()
        run(item, made.summary)
      })
    made = rowMenu({name: item.title, items: [choice(to.move, moveWorkflow), choice(to.copy, copyWorkflow)]}, document)
    return made.details
  }

  // Newest first. Nothing of a run is asked for before it is opened.
  function runList(held) {
    const detail = node('details', 'wp-runs')
    detail.append(node('summary', null, 'View runs'))
    const rows = node('div', 'wf-actions')
    for (const one of [...held.runs].reverse()) {
      const by = one.draftedBy ? ' · drafted by ' + authorName(one.draftedBy) : ''
      const open = button(
        stateWord(one.state) + ' · revision ' + one.revision + by,
        () => showRun(held, one.operation, one.state),
        'btn'
      )
      open.dataset.run = one.operation
      rows.append(open)
    }
    detail.append(rows)
    return detail
  }

  // fromTop shows a new row, which may stand above those the list holds its place by.
  async function showLibrary(fromTop = false) {
    const turn = ++loads
    if (library) return void (await (fromTop ? library.top() : library.list.refresh()).catch(() => {}))
    pane.replaceChildren()
    const loading = loadingShell(pane, {label: 'Loading workflows', kind: 'list', document})
    try {
      const asked = chosen()
      const first = await listOf({limit: PAGE})
      if (disposed || turn !== loads) return
      // Another Universe was chosen meanwhile.
      if (asked !== chosen()) return (loading.cancel(), showLibrary(fromTop))
      library = makeLibrary(first)
      loading.ready(library.element)
    } catch (error) {
      if (disposed || turn !== loads) return
      loading.fail(sayOf(error), () => showLibrary())
    }
  }

  // ---------------------------------------------------------------- one workflow
  // A new workflow goes to the Universe that it was begun in.
  const blank = () => ({
    universe: chosen(),
    id: null,
    draft: null,
    revision: null,
    mode: 'drawn',
    name: '',
    prompt: '',
    graph: undefined,
    drafter: null,
    steps: null,
    check: null,
    runs: []
  })
  async function readSaved(id) {
    const {row, check, runs} = await call('workflows.read', {automation: id})
    const {body} = row
    return {
      ...blank(),
      id,
      revision: row.revision,
      mode: body.mode,
      universe: row.universe ?? null,
      away: row.away === true,
      name: row.title,
      prompt: (body.mode === 'instructions' ? body.nodes[0]?.instructions : body.shared) ?? '',
      graph: body.drawn ?? undefined,
      drafter: row.draftedBy ?? null,
      byItself: row.byItself,
      steps: check?.steps ?? null,
      check,
      runs
    }
  }
  // A draft is read as a reference: its name, its steps whole, what it would change, and who wrote it.
  async function readDraft(draft) {
    const reference = {
      v: 1,
      kind: 'draft',
      workspace: null,
      id: draft,
      universe: null,
      revision: null,
      sub: null,
      label: null
    }
    const found = await call('references.resolve', {reference, body: true})
    if (found.state !== 'ok' || !Array.isArray(found.body?.steps))
      throw Object.assign(Error('not_found'), {code: 'not_found'})
    const {body, item} = found
    return {
      ...blank(),
      id: body.automation === 'new' ? null : body.automation,
      draft,
      revision: body.base ?? null,
      name: body.name ?? item.title ?? '',
      graph: drawnOf(body.steps),
      drafter: item.draftedBy ?? item.author,
      steps: body.steps
    }
  }

  // `id` is a workflow, a draft ('draft_…') or null for a new one.
  async function openOne(id) {
    const turn = ++turns
    wanted = id
    const kept = paused.get(id)
    if (kept) {
      paused.delete(id)
      show(kept)
      return kept.paint()
    }
    if (id === null) {
      const editor = drawEditor(blank())
      show(editor)
      return editor.shown()
    }
    const holder = sheet('Edit workflow', 'wide')
    holder.actions.push(act('Cancel', () => close(id)))
    show(Object.assign(holder, {escape: () => close(id), paint() {}, dispose() {}}))
    const place = node('div')
    holder.body.append(place)
    const loading = loadingShell(place, {label: 'Loading workflow', document})
    try {
      const held = await (id.startsWith('draft_') ? readDraft(id) : readSaved(id))
      if (disposed || turn !== turns) return
      const editor = drawEditor(held, id)
      show(editor)
      editor.shown()
    } catch (error) {
      if (disposed || turn !== turns) return
      loading.fail(sayOf(error), () => openOne(id))
    }
  }

  // AI settings of one step, for the machine that the arrows lead back to.
  async function pick(anchor, onPick) {
    const {picker: cardPicker} = await import('./reference-card.js')
    const kinds = ['note', 'media', 'universe-entry', 'automation', 'chat', 'file']
    cardPicker({client: {call}, anchor, kinds, universe: () => modal?.universe ?? chosen(), onPick}).open()
  }

  function drawSteps(steps) {
    const list = node('ol', 'wp-steps wf-route wf-full')
    for (const step of steps) {
      const item = node('li', 'wf-node wf-phase')
      const where = [machineName(step.machine), step.provider].filter(Boolean).join(' · ')
      item.append(node('strong', null, step.title || 'Step'), node('small', null, where))
      // Whole, as plain text: nothing is cut and nothing is folded.
      if (step.instructions) item.append(node('pre', 'wp-instructions wf-instructions', step.instructions))
      list.append(item)
    }
    return list
  }

  // `from` is what the page was asked to open, and what Escape keeps it under.
  function drawEditor(held, from = null) {
    const view = sheet(held.id ? 'Edit workflow' : 'New workflow', 'wide')
    view.universe = held.universe
    const fields = node('div')
    const name = node('input', 'wp-name')
    name.type = 'text'
    name.maxLength = 60
    name.autocomplete = 'off'
    name.dir = 'auto'
    name.value = held.name
    name.setAttribute('aria-label', 'Name')
    const words = node('textarea', 'wp-words')
    words.autocomplete = 'off'
    words.dir = 'auto'
    words.value = held.prompt
    const drawnMode = () => held.mode === 'drawn'
    const nameLabel = node('label', 'field')
    const nameCaption = node('span')
    nameLabel.append(nameCaption, name)
    const wordsLabel = node('label', 'field')
    const wordsCaption = node('span')
    wordsLabel.append(wordsCaption, words)
    fields.append(nameLabel, wordsLabel)
    // It takes effect at once, apart from Save.
    if (held.id && !held.draft) {
      const label = node('label', 'field wf-byitself')
      const box = node('input')
      box.type = 'checkbox'
      box.checked = held.byItself !== false
      box.addEventListener('change', async () => {
        try {
          const result = await start('workflows.choose', {automation: held.id, on: box.checked}, {base: held.revision})
          if (result.problem) throw Object.assign(Error(result.problem), {code: result.problem})
          held.byItself = box.checked
        } catch (error) {
          box.checked = !box.checked
          warn(sayOf(error))
        }
      })
      label.append(box, node('span', null, 'Luma may use this by itself'))
      fields.append(label)
    }
    const status = node('p', 'wp-status')
    status.setAttribute('role', 'status')
    const alert = node('div', 'wp-alert wf-error')
    alert.setAttribute('role', 'alert')
    const review = node('section', 'wp-review')
    const canvasHost = node('div', 'wp-canvas wf-map')
    const checked = node('section', 'wp-check')
    checked.hidden = true

    /** @type {any} */
    let canvas = null,
      /** @type {any} */
      exports = null
    let dirty = false,
      redrawn = false,
      reworded = false,
      busy = false,
      reviewed = !held.drafter,
      gone = false

    const checkButton = act('Check', check)
    const cancelButton = act('Cancel', () => close(held.id))
    const saveButton = act('Save', save, 'primary')
    const wordsOnly = button('Instructions only', () => {
      held.mode = 'instructions'
      canvas?.dispose()
      canvas = null
      exports?.remove()
      view.side = view.side.filter(one => one !== exports)
      canvasHost.hidden = true
      paint()
      words.focus()
    })
    wordsOnly.className = 'btn quiet wp-only'
    view.side.push(checkButton)
    view.actions.push(cancelButton, saveButton)
    view.body.append(wordsOnly, fields, status, review, canvasHost, checked, alert)

    function paint() {
      const on = online(),
        drawn = drawnMode()
      offline.hidden = on
      view.size = drawn ? 'wide' : 'medium'
      view.sheet?.dialog.setAttribute('data-size', view.size)
      fields.className = drawn ? 'wf-fields' : ''
      nameCaption.textContent = drawn ? 'Name' : 'Name (optional)'
      name.placeholder = drawn ? 'Weekly review' : 'Use the first line'
      wordsCaption.textContent = drawn ? 'Instructions for all phases (optional)' : 'Instructions'
      words.placeholder = drawn ? 'Shared context or constraints…' : ''
      words.maxLength = drawn ? 600 : 2000
      words.rows = drawn ? 1 : 7
      checkButton.hidden = !drawn
      // A revision that somebody else drafted is saved only once its author and every instruction stand on the page.
      saveButton.disabled = busy || !on || !reviewed
      wordsOnly.hidden = held.id !== null || !!held.draft || !drawn || redrawn
    }
    const say = text => {
      status.textContent = text
    }
    const warn = (text, ...more) => alert.replaceChildren(text, ...more)
    function changed() {
      dirty = true
      alert.replaceChildren()
      say('')
      paint()
    }
    name.addEventListener('input', changed)
    words.addEventListener('input', () => {
      reworded = true
      changed()
    })

    async function configure(graph, id) {
      const target = workflowTarget(graph, id)
      const device = target && devices().find(d => d.id === (target.kind === 'machine' ? target.machineId : 'mac'))
      if (!device) return warn('Choose a machine for this step first.')
      const choose = picker ?? (await import('./provider-settings.js')).stepChoice
      const step = graph.nodes.find(n => n.id === id)
      return choose({
        shell,
        document,
        ...timed,
        target: device.id,
        choice: step.choice,
        inherited: target !== step ? target.choice : undefined,
        signal: closing.signal
      })
    }

    // ------------------------------------------------------------ who drafted it, and every instruction whole
    if (held.drafter) {
      const by = node('h3', null, 'Drafted by ' + authorName(held.drafter))
      by.dataset.drafter = ''
      review.append(by)
      if (held.steps) review.append(node('p', null, 'Read every step before you save.'), drawSteps(held.steps))
    } else review.hidden = true

    // ------------------------------------------------------------ the check
    const nodeButton = id =>
      [...canvasHost.querySelectorAll('[data-id]')].find(
        found => found.tagName?.toLowerCase() === 'button' && found.dataset.id === id
      )
    const nodeName = id => nodeButton(id)?.getAttribute('aria-label') ?? id
    function drawCheck(found) {
      checked.hidden = false
      checked.replaceChildren(node('h3', null, 'Check'))
      const at = found.refused ? (found.at ?? []) : found.missing.map(one => one.node)
      if (found.refused) {
        const line = node('p', 'wp-refused wf-offline', found.refused)
        line.setAttribute('role', 'alert')
        checked.append(line)
        if (at.length) checked.append(node('p', 'wp-at', 'Look at: ' + at.map(nodeName).join(', ')))
      } else {
        for (const one of found.missing) checked.append(node('p', 'wp-refused wf-offline', missingSays(one, nodeName)))
        if (!found.missing.length) checked.append(node('p', 'wp-fine', 'This workflow can run.'))
        checked.append(drawSteps(found.steps))
      }
      checked.scrollIntoView?.({block: 'nearest'})
      nodeButton(at[0])?.focus()
    }
    function check() {
      let plan
      try {
        plan = workflowPlan(canvas.read())
      } catch (error) {
        // The sentence of the drawing. Which node it is, a save or the dry run of a saved revision says.
        return drawCheck({refused: /** @type {Error} */ (error).message, at: [], steps: [], missing: []})
      }
      if (!dirty && held.check) return drawCheck(held.check)
      const steps = plan.steps.map(step => ({
        title: step.text.split('\n')[0].slice(0, 80),
        machine: step.kind === 'human' ? null : step.machine || 'mac',
        provider: step.choice?.id ?? null,
        instructions: [...step.labels, step.text].join('\n')
      }))
      drawCheck({refused: null, at: null, missing: [], steps})
    }

    // ------------------------------------------------------------ save
    /** @param {any} result @param {string | null} [sentence] what the drawing of the page was refused for */
    function refusedSave(result, sentence = null) {
      const at = result.data?.find(item => item.kind === 'field')?.value
      // A drawing that is refused comes back with its node, or with 'drawn' where no node is named.
      if (result.problem === 'invalid_input' && typeof at === 'string' && (sentence || !FIELDS[at]))
        return drawCheck({refused: sentence ?? FIELDS.drawn, at: at === 'drawn' ? [] : [at], steps: [], missing: []})
      if (result.problem === 'stale_revision')
        return warn(
          SAYS.stale_revision + ' ',
          button('Load the newest', () => openOne(held.draft ?? held.id), 'btn')
        )
      if (result.problem === 'invalid_input' && typeof at === 'string' && FIELDS[at]) {
        if (at === 'name') name.focus()
        return warn(FIELDS[at])
      }
      warn(sayOf({code: result.problem}))
    }
    async function save() {
      if (saveButton.disabled) return
      // Nothing was changed, so no revision is written.
      if (!dirty && !held.draft && held.id !== null) return close(held.id)
      const input = {}
      /** @type {string | null} */
      let sentence = null
      const title = name.value.trim()
      if (held.id) input.automation = held.id
      if (title) input.name = title
      else if (!held.draft && drawnMode()) {
        warn('Name this workflow first.')
        return name.focus()
      }
      // A draft is saved as it stands, with what the owner changed here beside it.
      if (!held.draft || reworded) input.prompt = words.value.trim()
      if (held.draft) input.draft = held.draft
      if (drawnMode() && (!held.draft || redrawn)) {
        try {
          input.drawn = JSON.stringify(workflowPlan(canvas.read()).graph)
        } catch (error) {
          // It is sent as it stands: nothing is saved, and the refusal of the start names the node.
          sentence = /** @type {Error} */ (error).message
          input.drawn = JSON.stringify(canvas.read())
        }
      } else if (!drawnMode() && !input.prompt) {
        warn('Write the instructions first.')
        return words.focus()
      }
      // What one request of the link carries.
      if (input.drawn?.length > 60000) {
        warn('This workflow is too large to save. Make it shorter or split it in two.')
        return
      }
      busy = true
      paint()
      say('Saving…')
      try {
        // A draft has its Universe already, and a saved workflow keeps its own.
        const universe = held.id === null && !held.draft ? sendable(shell, held.universe) : null
        const result = await start('workflows.save', input, {base: held.revision, ...(universe && {universe})})
        if (gone) return
        if (result.problem) {
          say('')
          return refusedSave(result, sentence)
        }
        shell.toast('Workflow saved')
        close()
        if (held.id) forget(held.id)
        await showLibrary(!held.id)
      } catch (error) {
        if (gone) return
        say('')
        warn(sayOf(error))
      } finally {
        busy = false
        if (!gone) paint()
      }
    }

    paint()
    return Object.assign(view, {
      paint,
      // Escape pauses the editing. What was changed is there again when it is opened.
      escape() {
        if (busy) return
        if (!dirty && !redrawn) return close(held.id)
        paused.set(from, this)
        drop(true)
        wanted = null
        shell.toast('Draft kept here. Choose ' + (from ? 'Edit' : 'New workflow') + ' to continue.')
      },
      // Called once the editor stands in the page: the canvas measures its board.
      shown() {
        if (drawnMode()) {
          canvas = /** @type {any} */ (workflowCanvas)(canvasHost, {
            graph: held.graph,
            devices: devices(),
            configure,
            references: {pick},
            onChange() {
              redrawn = true
              changed()
            }
          })
          // The drawing as it stands on the page, saved or not, as a picture or as JSON.
          exports = exportControls(
            () => ({
              kind: 'workflow',
              name: name.value.trim(),
              brief: words.value.trim(),
              graph: canvas.read(),
              devices: devices()
            }),
            document
          )
          // At the start of the footer, before Check.
          view.side.unshift(exports)
          exports.dataset.side = ''
          view.sheet.footer.prepend(exports)
        } else canvasHost.hidden = true
        reviewed = true
        paint()
        // What the dry run of the saved revision found is said at once, with its node.
        if (held.check && (held.check.refused || held.check.missing.length)) drawCheck(held.check)
        else name.focus()
      },
      dispose() {
        gone = true
        canvas?.dispose()
      }
    })
  }

  const missingSays = (one, nameOf) =>
    nameOf(one.node) +
    (one.what === 'machine' ? ' names a machine that is no longer there.' : ' has no provider to run on.')

  // ---------------------------------------------------------------- remove
  function askRemove(item) {
    const view = sheet('Remove workflow?', 'small')
    view.universe = item.universe
    const alert = node('p', 'wp-alert wf-error')
    alert.setAttribute('role', 'alert')
    view.body.append(
      node(
        'p',
        null,
        'Remove “' + item.title + '”? Its runs stay. Schedules and goals that use it stop until you choose another.'
      ),
      alert
    )
    const cancel = act('Cancel', () => close(item.id))
    const sure = act(
      'Remove',
      async () => {
        sure.disabled = cancel.disabled = true
        try {
          const result = await start('workflows.save', {automation: item.id, remove: true}, {base: item.revision})
          if (modal !== view) return
          if (result.problem) {
            alert.textContent = sayOf({code: result.problem})
            if (result.problem === 'stale_revision') forget(item.id)
            return
          }
          close()
          reads.delete(item.id)
          paused.delete(item.id)
          library?.list.remove(item.id)
          shell.toast('Workflow removed')
          await showLibrary()
        } catch (error) {
          alert.textContent = sayOf(error)
        } finally {
          sure.disabled = cancel.disabled = false
        }
      },
      'danger'
    )
    sure.dataset.online = ''
    sure.disabled = !online()
    view.actions.push(cancel, sure)
    show(
      Object.assign(view, {
        escape: () => close(item.id),
        paint: () => {
          sure.disabled = !online()
        },
        dispose() {}
      })
    )
    cancel.focus()
  }

  // ---------------------------------------------------------------- run
  // What a run gets, shown before it starts.
  function openRun(held) {
    const view = sheet('Run ' + held.name + '?')
    view.universe = held.universe
    const plan = held.mode === 'instructions' ? null : planOf(held.graph)
    const given = node('textarea', 'wp-given')
    given.rows = 2
    given.maxLength = 2000
    given.dir = 'auto'
    given.placeholder = 'Add context for the phases…'
    given.setAttribute('aria-label', 'Input for this run')
    const label = node('label', 'field')
    label.append(node('span', null, 'Input for this run (optional)'), given)
    const alert = node('p', 'wp-alert wf-error')
    alert.setAttribute('role', 'alert')
    const found = held.check
    if (held.prompt) view.body.append(node('p', 'wf-brief', held.prompt))
    if (plan) view.body.append(routeOf(plan, true))
    const nameOf = id => held.graph?.nodes.find(one => one.id === id)?.text.split('\n')[0] || 'Step'
    if (found?.refused) view.body.append(node('p', 'wp-refused wf-offline', found.refused))
    for (const one of found?.missing ?? [])
      view.body.append(node('p', 'wp-refused wf-offline', missingSays(one, nameOf)))
    view.body.append(label, alert)
    let busy = false
    const cancel = act('Cancel', () => close(held.id))
    const go = act(
      'Run',
      async () => {
        if (go.disabled) return
        busy = true
        paint()
        alert.replaceChildren()
        try {
          const result = await start(
            'automations.run',
            {
              automation: held.id,
              revision: held.revision,
              input: given.value.trim() ? [{name: 'input', value: given.value.trim()}] : []
            },
            {wait: 0}
          )
          if (modal !== view) return
          const operation = result.ids?.operation
          if (result.problem && !operation) {
            alert.textContent = sayOf({code: result.problem})
            return
          }
          forget(held.id)
          showRun(held, operation, result.state)
        } catch (error) {
          alert.textContent = sayOf(error)
        } finally {
          busy = false
          paint()
        }
      },
      'primary'
    )
    function paint() {
      go.disabled = busy || !online() || !!found?.refused
    }
    view.side.push(exportsOf(held))
    view.actions.push(cancel, go)
    paint()
    show(Object.assign(view, {escape: () => close(held.id), paint, dispose() {}}))
    cancel.focus()
  }

  // The steps of one run with their results, and while it goes on, its card and what follows the answer.
  function showRun(held, operation, state) {
    const view = sheet('Run of ' + held.name)
    view.universe = held.universe
    const mine = new AbortController()
    const signal = AbortSignal.any([mine.signal, closing.signal])
    const line = node('p', 'wp-status', stateWord(state))
    line.setAttribute('role', 'status')
    const list = node('ol', 'wp-steps wf-route wf-full')
    const cardHost = node('div', 'wp-cards')
    const stop = button('Stop', () => steer('stop'), 'btn')
    const go = button('Continue', () => steer('continue'), 'btn')
    const controls = node('div', 'wf-actions')
    controls.append(stop, go)
    const section = node('section', 'wp-run')
    section.append(line, controls, list, cardHost)
    view.body.append(section)
    view.actions.push(act('Close', () => close(held.id)))
    /** @type {any} */
    let card = null,
      /** @type {string | null} */
      shownCard = null
    const controlsFor = now => {
      stop.hidden = !['running', 'waiting'].includes(now)
      go.hidden = !['blocked', 'stopped'].includes(now)
      line.textContent = stateWord(now)
    }
    show(
      Object.assign(view, {
        escape: () => close(held.id),
        paint() {},
        dispose() {
          mine.abort()
        }
      })
    )
    controlsFor(state)

    // Why a blocked run stands, where a step names something that this account can no longer read.
    async function unread() {
      const found = []
      for (const step of held.graph?.nodes ?? [])
        for (const reference of step.references ?? []) {
          const {state} = await call('references.resolve', {reference, body: false})
          if (state === 'ok' || state === 'older') continue
          const title = step.text.split('\n')[0] || step.instructions?.split('\n')[0] || 'Step'
          found.push(
            '“' + title + '” cannot run: “' + (reference.label || reference.kind) + '” is gone or not allowed.'
          )
        }
      return found.join(' ')
    }
    async function steer(entry) {
      stop.disabled = go.disabled = true
      try {
        const result = await call(entry, {operation}, signal)
        if (result.problem) line.textContent = sayOf({code: result.problem})
        else watch()
      } catch (error) {
        if (!signal.aborted) line.textContent = sayOf(error)
      } finally {
        stop.disabled = go.disabled = false
      }
    }
    async function drawRunSteps() {
      const {steps} = await call('workflows.run', {operation}, signal)
      const unnamed = step => step.machine && !devices().some(d => d.id === step.machine)
      if (!listed && steps.some(unnamed)) await nameMachines().catch(() => {})
      list.replaceChildren(
        ...steps.map(step => {
          const item = node('li', 'wf-node wf-phase')
          item.dataset.step = String(step.index)
          const where = [machineName(step.machine), step.provider, stateWord(step.state)].filter(Boolean).join(' · ')
          item.append(node('strong', null, step.title || 'Step'), node('small', null, where))
          const {reply} = step
          if (reply?.left) {
            const why = reply.left === 'restricted' ? 'This result may not be read here.' : 'This result is gone.'
            item.append(node('p', 'wp-note', why))
          } else if (reply) {
            item.append(node('pre', 'wp-reply wf-instructions', reply.text))
            if (reply.rest)
              item.append(
                node('p', 'wp-note', 'The first ' + reply.text.length + ' of ' + reply.length + ' characters. '),
                button(
                  'Read the rest in its chat',
                  () => {
                    close()
                    shell.go('chat', reply.rest.chat)
                  },
                  'btn'
                )
              )
          }
          for (const made of step.items) {
            const text = made.left
              ? made.kind + (made.left === 'restricted' ? ': may not be read here' : ': gone')
              : made.kind === 'artefact'
                ? made.name + ' · ' + machineName(made.machine)
                : made.kind + ': ' + made.title
            item.append(node('p', 'wp-item', text))
          }
          return item
        })
      )
    }
    async function drawCard(handoff) {
      if (shownCard === handoff) return
      const found = await call('inspect', {handoff, wait: 0}, signal)
      const value = found?.data?.find(item => item.kind === 'card')?.value
      if (!value || signal.aborted) return
      card?.dispose()
      shownCard = handoff
      // The answer goes out through the card, and the run is followed again from there.
      const client = {
        call: (entry, input, options) => shell.engine.call(entry, input, options),
        async answer(...given) {
          const result = await shell.engine.answer(...given)
          watch()
          return result
        }
      }
      card = requestCard(cardHost, value, {
        client,
        label: (kind, id) => (kind === 'machine' ? machineName(id) : null)
      })
    }
    let watching = false,
      again = false
    async function watch() {
      if (watching) {
        again = true
        return
      }
      watching = true
      try {
        do {
          again = false
          await drawRunSteps()
          const result = await shell.engine.follow(operation, {signal, on: () => drawRunSteps().catch(() => {})})
          if (signal.aborted) return
          await drawRunSteps()
          controlsFor(result.state)
          forget(held.id)
          if (result.state === 'blocked') {
            const why = await unread()
            if (why && !signal.aborted) line.textContent = stateWord('blocked') + '. ' + why
          }
          if (result.state === 'waiting' && result.waiting?.handoff) await drawCard(result.waiting.handoff)
          else {
            card?.dispose()
            card = shownCard = null
          }
        } while (again && !signal.aborted)
      } catch (error) {
        if (!signal.aborted) line.textContent = sayOf(error)
      } finally {
        watching = false
      }
    }
    signal.addEventListener('abort', () => card?.dispose(), {once: true})
    const first = ['running', 'waiting', 'blocked'].includes(state) && shell.engine ? watch : drawRunSteps
    first().catch(error => {
      if (!signal.aborted) line.textContent = sayOf(error)
    })
  }

  const offUniverse = followUniverse(shell, () => void library?.renew().catch(() => {}))
  const offName = shell.universe?.on?.(() => {
    if (modal && !hidden && told === null) tell(homeOf(modal))
  })
  if (wanted) void openOne(wanted)
  void showLibrary()

  /** @type {any} */
  let place = null,
    hidden = false
  return {
    update(state, next) {
      if (disposed) return
      if (place && library) void library.list.restore(place).catch(() => {})
      place = null
      if (hidden && modal) {
        hidden = false
        stand(modal)
      }
      if (next?.id && next !== taken) {
        taken = next
        if (next.id !== wanted) return void openOne(next.id)
      }
      offline.hidden = online()
      for (const one of root.querySelectorAll('[data-online]')) one.disabled = !online()
      modal?.paint()
    },
    park() {
      place = library ? library.list.place() : null
      tell(null)
      // A dialog left open would hold the page that comes next.
      if (modal) {
        hidden = true
        pane.before(offline)
        modal.sheet.close()
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      offUniverse()
      offName?.()
      tell(null)
      closing.abort()
      drop()
      for (const one of paused.values()) one.dispose()
      paused.clear()
      library?.dispose()
      root.remove()
    }
  }
}
