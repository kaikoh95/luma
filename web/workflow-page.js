// @ts-check
// The workflow page of the new shell (Contract 5.18, 4 and 7, over Contract 5.2). The same file runs in the app and
// in the portal: the library, the canvas, the check, who drafted a revision with every instruction, and the steps
// of a run with their results. Save, Run and Schedule are three buttons, and none does the work of another.
import {createList} from './list-window.js'
import {exportControls} from './diagram-export.js'
import {loadingShell} from './loading-shell.js'
import {diagramDevices} from './references.js'
import {authorName, requestCard} from './request-card.js'
import {searchField} from './search-field.js'
import {workflowCanvas} from './workflow-canvas.js'
import {workflowPlan, workflowTarget} from './workflow-plan.js'

const ROW_HEIGHT = 64,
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

export async function load(options = {}) {
  return {mount: (host, shell, seed) => mount(host, shell, seed, options)}
}

// The page's own style, and that of the canvas where today's page has not brought it.
function addStyle(document) {
  for (const href of ['/workflow-canvas.css', '/workflow-page.css']) {
    if (document.querySelector('link[href^="' + href + '"]')) continue
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    document.head.append(link)
  }
}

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
  addStyle(document)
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
  // An action of the registry, with one key for one press.
  const start = (action, input, more = {}) => call('start', {action, input, key: uuid(), ...more})
  const devices = () => diagramDevices(shell.state())
  const machineName = id =>
    id == null ? null : (devices().find(d => d.id === id)?.name ?? (id === 'mac' ? 'Luma' : id))

  const root = node('div', 'workflow-page')
  const offline = node('p', 'wp-offline', 'Luma is offline. Saving and running wait until it is back.')
  offline.setAttribute('role', 'status')
  const pane = node('div', 'wp-pane')
  root.append(offline, pane)
  host.append(root)

  /** @type {any} */
  let library = null,
    /** @type {any} */
    editor = null
  let disposed = false,
    turns = 0,
    wanted = seed?.id ?? null
  const online = () => shell.online() !== false && !!shell.engine
  offline.hidden = online()

  // ---------------------------------------------------------------- the library
  function makeLibrary(first) {
    const element = node('section', 'wp-library')
    const head = node('div', 'wp-head library-head')
    const box = node('div', 'wp-list')
    const note = node('p', 'wp-alert')
    note.setAttribute('role', 'alert')
    let given = first
    const list = createList(box, {
      label: 'Workflows',
      height: ROW_HEIGHT,
      empty: 'No workflows yet. Choose New workflow to draw one.',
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
          const found = await call(
            'workflows.list',
            {limit: PAGE, ...(cursor != null && {cursor}), ...(query && {query})},
            signal
          )
          note.replaceChildren()
          return found
        } catch (error) {
          if (!signal.aborted && !disposed)
            note.replaceChildren(
              'Workflows did not load. ',
              button('Try again', () => list.refresh())
            )
          throw error
        }
      },
      row(item) {
        const row = node('div', 'wp-row')
        const steps =
          item.mode === 'instructions' ? 'Instructions only' : item.steps === 1 ? '1 step' : item.steps + ' steps'
        const by = item.draftedBy ? ' · Drafted by ' + authorName(item.draftedBy) : ''
        const open = button(item.title, () => openOne(item.id), 'wp-open')
        open.dataset.workflow = item.id
        row.append(open, node('span', 'wp-meta', steps + by))
        return row
      }
    })
    // Enter on a row opens its workflow.
    box.addEventListener('keydown', event => {
      const at = event.target
      if (event.key !== 'Enter' || !at.classList?.contains('luma-row')) return
      event.preventDefault()
      at.querySelector('.wp-open')?.click()
    })
    const field = searchField({
      label: 'Search workflows',
      search: query => list.search(query).catch(() => {}),
      show: () => {},
      ...timed,
      document
    })
    head.append(
      node('h1', null, 'Workflows'),
      button('New workflow', () => openOne(null), 'library-create')
    )
    element.append(head, field.element, note, box)
    return {
      element,
      list,
      dispose() {
        field.dispose()
        list.dispose()
      }
    }
  }

  async function showLibrary(focus) {
    const turn = ++turns
    wanted = null
    editor?.dispose()
    editor = null
    if (library) {
      pane.replaceChildren(library.element)
      await library.list.refresh().catch(() => {})
      if (focus && turn === turns) library.list.focus(focus)
      return
    }
    pane.replaceChildren()
    const loading = loadingShell(pane, {label: 'Loading workflows', document})
    try {
      const first = await call('workflows.list', {limit: PAGE})
      if (disposed || turn !== turns) return
      library = makeLibrary(first)
      loading.ready(library.element)
    } catch (error) {
      if (disposed || turn !== turns) return
      loading.fail(sayOf(error), () => showLibrary(focus))
    }
  }

  // ---------------------------------------------------------------- one workflow
  const blank = () => ({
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
      name: row.title,
      prompt: (body.mode === 'instructions' ? body.nodes[0]?.instructions : body.shared) ?? '',
      graph: body.drawn ?? undefined,
      drafter: row.draftedBy ?? null,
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
  async function openOne(id, run = null) {
    const turn = ++turns
    wanted = id
    editor?.dispose()
    editor = null
    pane.replaceChildren()
    const back = button('‹ Workflows', () => showLibrary(id), 'wp-back')
    if (id === null) {
      editor = drawEditor(blank(), back)
      pane.replaceChildren(editor.element)
      return editor.shown(null)
    }
    const loading = loadingShell(pane, {label: 'Loading workflow', document})
    try {
      const held = await (id.startsWith('draft_') ? readDraft(id) : readSaved(id))
      if (disposed || turn !== turns) return
      editor = drawEditor(held, back)
      loading.ready(editor.element)
      editor.shown(run)
    } catch (error) {
      if (disposed || turn !== turns) return
      loading.fail(sayOf(error), () => openOne(id))
      pane.prepend(back)
    }
  }

  function drawEditor(held, back) {
    const element = node('section', 'wp-editor')
    const bar = node('div', 'wp-bar'),
      actions = node('div', 'wp-actions')
    const name = node('input', 'wp-name')
    name.type = 'text'
    name.maxLength = 60
    name.autocomplete = 'off'
    name.dir = 'auto'
    name.value = held.name
    name.placeholder = 'Name'
    name.setAttribute('aria-label', 'Name')
    const words = node('textarea', 'wp-words')
    const drawnMode = () => held.mode === 'drawn'
    const wordsLabel = node('label', 'wp-field')
    const wordsCaption = node('span')
    words.dir = 'auto'
    words.value = held.prompt
    wordsLabel.append(wordsCaption, words)
    const status = node('p', 'wp-status')
    status.setAttribute('role', 'status')
    const alert = node('div', 'wp-alert')
    alert.setAttribute('role', 'alert')
    const review = node('section', 'wp-review')
    const canvasHost = node('div', 'wp-canvas')
    const checked = node('section', 'wp-check')
    const runs = node('section', 'wp-runs')
    const runPane = node('section', 'wp-run')
    checked.hidden = runPane.hidden = true

    /** @type {any} */
    let canvas = null,
      /** @type {AbortController | null} */
      live = null,
      /** @type {any} */
      exports = null,
      /** @type {string | null} */
      runState = null
    let dirty = false,
      redrawn = false,
      reworded = false,
      busy = false,
      reviewed = !held.drafter,
      gone = false

    const checkButton = button('Check', check)
    const saveButton = button('Save', save, 'wp-primary')
    const runButton = button('Run', run)
    const scheduleButton = button('Schedule', () => shell.go('schedules'))
    const removeButton = button('Remove', askRemove, 'wp-remove')
    const given = node('input', 'wp-given')
    given.type = 'text'
    given.maxLength = 2000
    given.dir = 'auto'
    given.placeholder = 'Input for this run (optional)'
    given.setAttribute('aria-label', 'Input for this run')
    const wordsOnly = button('Instructions only', () => {
      held.mode = 'instructions'
      canvas?.dispose()
      canvas = null
      exports?.remove()
      canvasHost.hidden = true
      paint()
      words.focus()
    })
    actions.append(checkButton, saveButton, given, runButton, scheduleButton, removeButton)
    bar.append(back, name, actions)

    function paint() {
      const on = online()
      offline.hidden = on
      wordsCaption.textContent = drawnMode() ? 'Instructions for every step (optional)' : 'Instructions'
      words.maxLength = drawnMode() ? 600 : 2000
      words.rows = drawnMode() ? 2 : 8
      checkButton.hidden = !drawnMode()
      // A revision that somebody else drafted is saved only once its author and every instruction stand on the page.
      saveButton.disabled = busy || !on || !reviewed || (!dirty && !held.draft && held.id !== null)
      runButton.disabled =
        busy ||
        !on ||
        held.id === null ||
        !!held.draft ||
        dirty ||
        (runState !== null && ['running', 'waiting'].includes(runState))
      scheduleButton.disabled = held.id === null || !!held.draft || dirty
      removeButton.hidden = given.hidden = held.id === null || !!held.draft
      wordsOnly.hidden = held.id !== null || !!held.draft || !drawnMode() || redrawn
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

    // AI settings of one step, for the machine that the arrows lead back to.
    async function pick(anchor, onPick) {
      const {picker} = await import('./reference-card.js')
      const kinds = ['note', 'media', 'universe-entry', 'automation', 'chat', 'file']
      picker({client: {call}, anchor, kinds, onPick}).open()
    }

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
    function drawSteps(steps) {
      const list = node('ol', 'wp-steps')
      for (const step of steps) {
        const item = node('li')
        const where = [machineName(step.machine), step.provider].filter(Boolean).join(' · ')
        item.append(node('strong', null, step.title || 'Step'), node('small', null, where))
        // Whole, as plain text: nothing is cut and nothing is folded.
        if (step.instructions) item.append(node('pre', 'wp-instructions', step.instructions))
        list.append(item)
      }
      return list
    }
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
        const line = node('p', 'wp-refused', found.refused)
        line.setAttribute('role', 'alert')
        checked.append(line)
        if (at.length) checked.append(node('p', 'wp-at', 'Look at: ' + at.map(nodeName).join(', ')))
      } else {
        for (const one of found.missing)
          checked.append(
            node(
              'p',
              'wp-refused',
              nodeName(one.node) +
                (one.what === 'machine' ? ' names a machine that is no longer there.' : ' has no provider to run on.')
            )
          )
        if (!found.missing.length) checked.append(node('p', 'wp-fine', 'This workflow can run.'))
        checked.append(drawSteps(found.steps))
      }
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
          button('Load the newest', () => openOne(held.draft ?? held.id))
        )
      if (result.problem === 'invalid_input' && typeof at === 'string' && FIELDS[at]) {
        if (at === 'name') name.focus()
        return warn(FIELDS[at])
      }
      warn(sayOf({code: result.problem}))
    }
    async function save() {
      if (saveButton.disabled) return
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
        const result = await start('workflows.save', input, {base: held.revision})
        if (gone) return
        if (result.problem) {
          say('')
          return refusedSave(result, sentence)
        }
        // A new row has an ID that the answer does not name. Its name is used once in an account.
        let id = held.id
        if (!id) {
          const wantedTitle = (title || held.name).toLowerCase()
          const {items} = await call('workflows.list', {query: title || held.name, limit: PAGE})
          id = items.find(item => item.title.toLowerCase() === wantedTitle)?.id ?? null
        }
        if (gone) return
        shell.toast('Workflow saved')
        if (id) await openOne(id)
        else await showLibrary()
      } catch (error) {
        if (gone) return
        say('')
        warn(sayOf(error))
      } finally {
        busy = false
        if (!gone) paint()
      }
    }
    function askRemove() {
      const sure = button('Remove “' + held.name + '”', async () => {
        busy = true
        paint()
        try {
          const result = await start('workflows.save', {automation: held.id, remove: true}, {base: held.revision})
          if (gone) return
          if (result.problem) return refusedSave(result)
          library?.list.remove(held.id)
          shell.toast('Workflow removed')
          await showLibrary()
        } catch (error) {
          if (!gone) warn(sayOf(error))
        } finally {
          busy = false
          if (!gone) paint()
        }
      })
      const keep = button('Keep it', () => {
        alert.replaceChildren()
        removeButton.focus()
      })
      warn('Its runs stay. Schedules and goals that use it stop until you choose another. ', sure, keep)
      keep.focus()
    }

    // ------------------------------------------------------------ runs
    function drawRuns() {
      runs.replaceChildren(node('h3', null, 'Runs'))
      if (!held.runs.length) return runs.append(node('p', 'wp-meta', 'No runs yet.'))
      // Newest first. Nothing of a run is asked for before it is opened.
      for (const one of [...held.runs].reverse()) {
        const by = one.draftedBy ? ' · drafted by ' + authorName(one.draftedBy) : ''
        const open = button(
          stateWord(one.state) + ' · revision ' + one.revision + by,
          () => showRun(one.operation, one.state),
          'wp-run-open'
        )
        open.dataset.run = one.operation
        runs.append(open)
      }
    }

    function endFollow() {
      live?.abort()
      live = null
      runState = null
    }
    // The steps of one run with their results, and while it goes on, its card and what follows the answer.
    async function showRun(operation, state) {
      endFollow()
      const mine = (live = new AbortController())
      const signal = AbortSignal.any([mine.signal, closing.signal])
      runPane.hidden = false
      const title = node('h3', null, 'Run')
      const line = node('p', 'wp-status', stateWord(state))
      line.setAttribute('role', 'status')
      const list = node('ol', 'wp-steps')
      const cardHost = node('div', 'wp-cards')
      const stop = button('Stop', () => act('stop'))
      const go = button('Continue', () => act('continue'))
      const controls = node('div', 'wp-actions')
      controls.append(stop, go)
      runPane.replaceChildren(title, line, controls, list, cardHost)
      title.tabIndex = -1
      title.focus()
      /** @type {any} */
      let card = null,
        /** @type {string | null} */
        shownCard = null
      const controlsFor = now => {
        if (live === mine) runState = now
        stop.hidden = !['running', 'waiting'].includes(now)
        go.hidden = !['blocked', 'stopped'].includes(now)
        line.textContent = stateWord(now)
        if (!gone) paint()
      }
      controlsFor(state)

      async function act(entry) {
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
        list.replaceChildren(
          ...steps.map(step => {
            const item = node('li')
            item.dataset.step = String(step.index)
            const where = [machineName(step.machine), step.provider, stateWord(step.state)].filter(Boolean).join(' · ')
            item.append(node('strong', null, step.title || 'Step'), node('small', null, where))
            const {reply} = step
            if (reply?.left) {
              const why = reply.left === 'restricted' ? 'This result may not be read here.' : 'This result is gone.'
              item.append(node('p', 'wp-meta', why))
            } else if (reply) {
              item.append(node('pre', 'wp-reply', reply.text))
              if (reply.rest)
                item.append(
                  node('p', 'wp-meta', 'The first ' + reply.text.length + ' of ' + reply.length + ' characters. '),
                  button('Read the rest in its chat', () => shell.go('chat', reply.rest.chat))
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
      try {
        if (['running', 'waiting', 'blocked'].includes(state) && shell.engine) await watch()
        else await drawRunSteps()
      } catch (error) {
        if (!signal.aborted) line.textContent = sayOf(error)
      }
    }

    async function run() {
      if (runButton.disabled) return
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
        if (gone) return
        const operation = result.ids?.operation
        if (result.problem && !operation) {
          const at = result.data?.find(item => item.kind === 'field')?.value
          warn(sayOf({code: result.problem}))
          if (Array.isArray(at)) drawCheck({refused: sayOf({code: result.problem}), at, steps: [], missing: []})
          return
        }
        held.runs = [...held.runs, {operation, revision: held.revision, state: result.state, draftedBy: held.drafter}]
        drawRuns()
        busy = false
        void showRun(operation, result.state)
      } catch (error) {
        if (!gone) warn(sayOf(error))
      } finally {
        busy = false
        if (!gone) paint()
      }
    }

    element.append(bar, status, alert, review, wordsLabel, wordsOnly, canvasHost, checked, runs, runPane)
    drawRuns()
    paint()

    return {
      element,
      held,
      paint,
      // Called once the editor stands in the page: the canvas measures its board.
      shown(openRun) {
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
          actions.append(exports)
        } else canvasHost.hidden = true
        reviewed = true
        paint()
        // What the dry run of the saved revision found is said at once, with its node.
        if (held.check && (held.check.refused || held.check.missing.length)) drawCheck(held.check)
        else name.focus()
        const found = openRun && held.runs.find(one => one.operation === openRun)
        if (found) void showRun(found.operation, found.state)
      },
      dispose() {
        gone = true
        endFollow()
        canvas?.dispose()
      }
    }
  }

  if (wanted) void openOne(wanted)
  else void showLibrary()

  /** @type {any} */
  let place = null
  return {
    update(state, next) {
      if (disposed) return
      if (place && library && !editor) void library.list.restore(place).catch(() => {})
      place = null
      if (next?.id && next.id !== wanted) return void openOne(next.id)
      offline.hidden = online()
      editor?.paint()
    },
    park() {
      place = library && !editor ? library.list.place() : null
    },
    dispose() {
      if (disposed) return
      disposed = true
      closing.abort()
      editor?.dispose()
      library?.dispose()
      root.remove()
    }
  }
}
