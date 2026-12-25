// The workflow page (Contract 5.18, 4 and 7, over Contract 5.2): the library, the canvas, the check, who drafted a
// revision, Save, Run and Schedule, and the steps of a run. The journeys run over the real host of the graph world,
// through the door of each surface. The other tests hand the page answers in the form of that door.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {createClient} from '../../web/engine-client.js'
import {graphWorld, ids, pairing} from '../support/graph-world.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

// The canvas imports its neighbours by the path the portal serves them at.
registerHooks({
  resolve(specifier, context, next) {
    if (!/^\/[a-z-]+\.js$/.test(specifier)) return next(specifier, context)
    return next(new URL('../../web' + specifier, import.meta.url).href, context)
  }
})
const {mount} = await import('../../web/workflow-page.js')

const devices = [
  {id: ids.desk, name: 'Desk', platform: 'macos', online: true, accountId: 'owner'},
  {id: ids.laptop, name: 'Laptop', platform: 'macos', online: true, accountId: 'owner'}
]
const report = text => ({events: [{type: 'report', text, outcome: 'reported', files: []}]})

// A document in which the canvas finds a board with a size and the list a view with a height.
function setting() {
  const document = fakeDocument()
  Object.assign(document.defaultView, {addEventListener() {}, removeEventListener() {}, cancelAnimationFrame() {}})
  document.box = node => (node.className === 'luma-row' ? {height: 64} : {})
  const create = document.createElement
  document.createElement = tag => {
    const node = create(tag)
    Object.assign(node, {clientLeft: 0, clientTop: 0, clientWidth: 320, clientHeight: 360, scrollTop: 0})
    Object.assign(node, {setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false})
    Object.defineProperty(node, 'offsetLeft', {get: () => parseFloat(node.style.left) || 0})
    Object.defineProperty(node, 'offsetTop', {get: () => parseFloat(node.style.top) || 0})
    return node
  }
  globalThis.document = document
  globalThis.window = {}
  loadModal(document, globalThis.window)
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  globalThis.Option = function (text, value) {
    return Object.assign(document.createElement('option'), {textContent: text, value})
  }
  const host = document.createElement('div')
  document.body.append(host)
  const all = () => document.body.all()
  const has = (node, name) => node.className.split(' ').includes(name)
  const on = {
    document,
    host,
    all,
    one: name => all().find(node => has(node, name)),
    every: name => all().filter(node => has(node, name)),
    button: text => all().find(node => node.tag === 'button' && node.textContent.trim() === text),
    field: label =>
      all().find(
        node => ['input', 'textarea', 'select'].includes(node.tag) && node.getAttribute('aria-label') === label
      ),
    text: () => document.body.textContent,
    onCard: (title, text) =>
      all()
        .find(node => node.tag === 'article' && node.querySelector('h3')?.textContent === title)
        .all()
        .find(node => node.tag === 'button' && node.textContent.trim() === text),
    // The canvas: a keyboard click on an item, its fields, its palette and the AI settings of the selected step.
    pick: node => on.one('wc-board').onclick({detail: 0, target: node}),
    item: kind => all().filter(node => node.tag === 'button' && node.dataset.kind === kind),
    type(label, text) {
      const field = on.field(label)
      field.value = text
      if (field.oninput) field.oninput()
      else field.dispatch('input')
    },
    add: title =>
      on
        .one('wc-palette')
        .all()
        .find(node => node.tag === 'button' && node.title === title)
        .click()
  }
  return on
}

let made = 0
const uuid = () => 'c0de0000-0000-4000-8000-' + String(++made).padStart(12, '0')

// The page over the door of one surface of a real host.
function pageOver(w, surface) {
  const on = setting()
  const asked = []
  const send = (entry, input) => {
    asked.push(entry === 'start' ? 'start ' + input.action : entry)
    return w.door.handle({surface, peer: surface === 'portal' ? {id: pairing} : null, body: {entry, input}})
  }
  const client = createClient({send, surface, clock: w.clock, uuid})
  const went = []
  const shell = {
    surface,
    engine: client,
    state: () => ({devices}),
    online: () => true,
    go: (...route) => went.push(route),
    toast() {},
    today: async () => ({})
  }
  // The provider of a step is the one its machine has.
  const picker = async ({target}) => ({choice: {id: target === ids.desk ? 'claude' : 'codex'}})
  const mounted = mount(on.host, shell, null, {uuid, clock: w.clock, picker})
  const settle = async (ms = 0) => {
    for (let turn = 0; turn < 4; turn++) await w.advance(turn ? 0 : ms)
  }
  const press = async text => {
    on.button(text).click()
    await settle()
  }
  return {...on, shell, mounted, asked, went, settle, press}
}

// Human, Luma, the desk with two phases, the laptop with one, and the result.
async function draw(on, name) {
  await on.press('New workflow')
  const machine = on.field('Machine')
  machine.value = ids.desk
  machine.onchange()
  const phase = async (label, words) => {
    on.type(label, words)
    on.one('wc-ai').click()
    await on.settle()
  }
  on.pick(on.item('phase')[0])
  await phase('Phase 1', 'Research the topic')
  on.add('Phase')
  await phase('Phase 2', 'Sum up what was found')
  on.add('Laptop')
  on.add('Phase')
  await phase('Phase 3', 'Build it')
  on.type('Name', name)
}

test('on both pages: a new workflow of three steps on two machines, check, save, run, read each result', async t => {
  const w = await graphWorld(t)
  for (const surface of ['app', 'portal']) {
    const on = pageOver(w, surface)
    await on.settle()
    const name = 'Ship from the ' + surface
    await draw(on, name)

    await on.press('Check')
    const checked = on.one('wp-check')
    assert.deepEqual(
      checked.querySelectorAll('li').map(step => step.querySelector('small').textContent),
      ['Desk · claude', 'Desk · claude', 'Laptop · codex'],
      surface
    )

    await on.press('Save')
    const row = w.view.rows('automations').find(one => one.title === name)
    assert.ok(row, surface + ': the workflow is saved')
    assert.deepEqual(
      row.body.nodes.filter(node => node.kind === 'step').map(node => [node.machine, node.provider, node.instructions]),
      [
        [ids.desk, 'claude', 'Research the topic'],
        [ids.desk, 'claude', 'Sum up what was found'],
        [ids.laptop, 'codex', 'Build it']
      ],
      surface
    )
    // The saved revision opens from its card, and its dry run says that it can run.
    on.onCard(name, 'Edit').click()
    await on.settle()
    assert.equal(on.field('Name').value, name)
    await on.press('Check')
    assert.ok(on.one('wp-fine'), surface)

    w.machines.script(report('Found three sources.'), report('They agree.'), report('Built and tested.'))
    await on.press('Cancel')
    on.onCard(name, 'Run workflow').click()
    await on.settle()
    await on.press('Run')
    await on.settle(1000)
    await on.settle(1000)
    const steps = on.one('wp-run').querySelectorAll('li')
    assert.deepEqual(
      steps.map(step => [step.querySelector('small').textContent, step.querySelector('pre')?.textContent]),
      [
        ['Desk · claude · Done', 'Found three sources.'],
        ['Desk · claude · Done', 'They agree.'],
        ['Laptop · codex · Done', 'Built and tested.']
      ],
      surface
    )
    assert.equal(w.view.rows('automations').filter(one => one.title === name).length, 1)
    on.mounted.dispose()
  }
})

// ---------------------------------------------------------------- over answers in the form of the door
const author = {kind: 'owner', id: 'owner', label: 'none'}
const agent = {kind: 'connection', id: 'conn_a', label: 'Research agent'}
const drawing = () => ({
  nodes: [
    {id: 'start', kind: 'human', x: 0, y: 0, text: ''},
    {id: 'luma', kind: 'luma', x: 0, y: 160, text: ''},
    {id: 'p1', kind: 'phase', x: 0, y: 320, text: 'Look it up'},
    {id: 'end', kind: 'result', x: 0, y: 480, text: ''}
  ],
  edges: [
    {id: 'e0', from: 'start', to: 'luma', label: ''},
    {id: 'e1', from: 'luma', to: 'p1', label: ''},
    {id: 'e2', from: 'p1', to: 'end', label: ''}
  ]
})
const head = (id, title, more = {}) => ({
  id,
  kind: 'automation',
  title,
  author,
  draftedBy: null,
  revision: 1,
  withheld: false,
  hold: null,
  next: null,
  ...more
})
const stepOf = (title, instructions, machine = 'mac', provider = 'claude') => ({
  title,
  machine,
  provider,
  instructions,
  needs: []
})
const result = (more = {}) => ({
  state: 'done',
  ids: {operation: 'op_1', run: 'run_1'},
  steps: [],
  waiting: null,
  problem: null,
  error: false,
  data: [],
  ...more
})
const refusal = (problem, at) =>
  result({state: 'failed', problem, error: true, ids: {operation: null}, data: at ? [{kind: 'field', value: at}] : []})

// The page over a client that answers from a table and records what it is asked.
async function page({items = [], read = {}, answers = {}, seed = null, online = true, hold = null} = {}) {
  const on = setting()
  const calls = []
  const state = {online}
  const answer = async (entry, input) => {
    calls.push([entry === 'start' ? 'start ' + input.action : entry, input])
    if (hold) await hold
    const key = entry === 'start' ? input.action : entry
    if (answers[key]) return answers[key](input)
    if (entry === 'workflows.list') return {items, next: null}
    if (entry === 'workflows.read') return structuredClone(read[input.automation])
    throw Object.assign(Error('not_found'), {code: 'not_found', status: 404})
  }
  const went = []
  const shell = {
    surface: 'app',
    engine: {call: answer, follow: async () => result({state: 'reported'}), answer: async () => result()},
    state: () => ({devices}),
    online: () => state.online,
    go: (...route) => went.push(route),
    toast() {},
    today: async () => ({})
  }
  const mounted = mount(on.host, shell, seed, {uuid})
  await flush()
  const press = async text => {
    on.button(text).click()
    await flush()
  }
  return {...on, shell, mounted, calls, went, state, press, asked: () => calls.map(call => call[0])}
}
const saved = (id, title, more = {}) => ({
  row: {
    ...head(id, title, more.head),
    body: {mode: 'drawn', drawn: drawing(), shared: null, nodes: []}
  },
  check: {
    steps: [stepOf('Look it up', 'Look it up')],
    refused: null,
    at: null,
    missing: [],
    digest: 'd',
    ...more.check
  },
  runs: more.runs ?? []
})

test('Save, Run and Schedule are three buttons, and none does the work of another', async () => {
  const on = await page({
    items: [head('w1', 'Morning', {mode: 'drawn', steps: 1})],
    read: {w1: saved('w1', 'Morning')},
    answers: {'workflows.save': () => result(), 'automations.run': () => result({state: 'reported'})}
  })
  const writes = () => on.asked().filter(entry => entry.startsWith('start '))

  await on.press('Schedule')
  assert.deepEqual(on.went, [['schedules']])
  assert.deepEqual(writes(), [])

  await on.press('Run workflow')
  assert.deepEqual(writes(), [])
  await on.press('Run')
  assert.deepEqual(writes(), ['start automations.run'])
  const [, sent] = on.calls.find(call => call[0] === 'start automations.run')
  assert.deepEqual([sent.input, sent.base], [{automation: 'w1', revision: 1, input: []}, undefined])
  await on.press('Close')

  // A change is saved by Save alone.
  await on.press('Edit')
  on.type('Name', 'Evening')
  await on.press('Save')
  assert.deepEqual(writes(), ['start automations.run', 'start workflows.save'])
  const [, save] = on.calls.find(call => call[0] === 'start workflows.save')
  assert.deepEqual([save.input.automation, save.input.name, save.base], ['w1', 'Evening', 1])
  assert.deepEqual(on.went, [['schedules']])
})

test('Remove is the last of the row of a workflow, as the shared danger button', async () => {
  const on = await page({
    items: [head('w1', 'Morning', {mode: 'drawn', steps: 1})],
    read: {w1: saved('w1', 'Morning')}
  })
  const remove = on.button('Remove')
  assert.equal(remove.className, 'btn danger wf-remove')
  assert.equal(remove.parentNode.childNodes.at(-1), remove)
  assert.ok(remove.parentNode.childNodes.some(node => node.className === 'diagram-exports'))
})

test('a draft of a connection shows its label and all instructions before Save can be pressed', async () => {
  const long = 'Read every page of the report and note each number. '.repeat(40).trim()
  let give
  const hold = new Promise(done => (give = done))
  const steps = [stepOf('Read', long, ids.desk), stepOf('Write', 'Write the summary.', 'mac', 'model')]
  const found = {
    state: 'ok',
    item: {title: 'Weekly numbers', author: agent, draftedBy: null},
    candidates: [],
    body: {automation: 'new', base: null, name: 'Weekly numbers', steps, digest: 'd', expires: 2e12}
  }
  const on = await page({
    seed: {id: 'draft_1'},
    hold,
    answers: {'references.resolve': () => found, 'workflows.save': () => result()}
  })
  // While the draft is read there is no Save to press.
  assert.equal(on.button('Save'), undefined)
  give()
  await flush()
  assert.deepEqual(on.calls[0], [
    'references.resolve',
    {
      reference: {
        v: 1,
        kind: 'draft',
        workspace: null,
        id: 'draft_1',
        universe: null,
        revision: null,
        sub: null,
        label: null
      },
      body: true
    }
  ])
  const review = on.one('wp-review')
  assert.equal(review.querySelector('h3').textContent, 'Drafted by Research agent')
  assert.deepEqual(
    review.querySelectorAll('pre').map(node => node.textContent),
    [long, 'Write the summary.']
  )
  assert.deepEqual(
    review.querySelectorAll('small').map(node => node.textContent),
    ['Desk · claude', 'Luma · model']
  )
  assert.equal(on.button('Save').disabled, false)
  assert.equal(on.button('Run'), undefined)

  // Saved as it stands: the draft alone, with no drawing of the page beside it.
  await on.press('Save')
  const [, save] = on.calls.find(call => call[0] === 'start workflows.save')
  assert.deepEqual([save.input, save.base], [{name: 'Weekly numbers', draft: 'draft_1'}, null])
})

test('a refused drawing names the node and focuses it', async () => {
  const sentence = 'Add a phase after this machine.'
  const on = await page({
    items: [head('w1', 'Imported', {mode: 'drawn', steps: 0})],
    read: {w1: saved('w1', 'Imported', {check: {steps: [], refused: sentence, at: ['p1']}})}
  })
  await on.press('Edit')
  const node = on.item('phase')[0]
  assert.equal(on.one('wp-refused').textContent, sentence)
  assert.equal(on.one('wp-at').textContent, 'Look at: ' + node.getAttribute('aria-label'))
  assert.equal(on.document.activeElement, node)

  // A step that a start would miss is named in the same way.
  const other = await page({
    items: [head('w2', 'Shed', {mode: 'drawn', steps: 1})],
    read: {w2: saved('w2', 'Shed', {check: {missing: [{node: 'p1', what: 'machine'}]}})}
  })
  await other.press('Edit')
  const missing = other.item('phase')[0]
  assert.equal(
    other.one('wp-refused').textContent,
    missing.getAttribute('aria-label') + ' names a machine that is no longer there.'
  )
  assert.equal(other.document.activeElement, missing)

  // A drawing of the page that is not saved yet: the save is sent, nothing is saved, and the refusal names the node.
  const fresh = await page({
    items: [head('w3', 'Open end', {mode: 'drawn', steps: 1})],
    read: {w3: saved('w3', 'Open end')},
    answers: {'workflows.save': () => refusal('invalid_input', 'p1')}
  })
  await fresh.press('Edit')
  fresh.pick(fresh.item('result')[0])
  fresh
    .all()
    .find(found => found.title === 'Remove node')
    .click()
  await fresh.press('Save')
  const last = fresh.item('phase')[0]
  assert.equal(fresh.one('wp-refused').textContent, 'End the path with one Result.')
  assert.equal(fresh.one('wp-at').textContent, 'Look at: ' + last.getAttribute('aria-label'))
  assert.equal(fresh.document.activeElement, last)
  assert.equal(fresh.field('Name').value, 'Open end')
})

test('a drawing that is not saved yet and is refused is named by the host with its node, and nothing is saved', async t => {
  const w = await graphWorld(t)
  const on = pageOver(w, 'portal')
  await on.settle()
  await draw(on, 'No end')
  on.pick(on.item('result')[0])
  on.all()
    .find(found => found.title === 'Remove node')
    .click()
  await on.press('Save')
  const last = on.item('phase')[2]
  assert.equal(on.one('wp-refused').textContent, 'End the path with one Result.')
  assert.equal(on.one('wp-at').textContent, 'Look at: ' + last.getAttribute('aria-label'))
  assert.equal(on.document.activeElement, last)
  assert.deepEqual(w.view.rows('automations'), [])
})

test('a run with a card shows it there, and the answer goes on', async t => {
  const w = await graphWorld(t)
  const on = pageOver(w, 'app')
  await on.settle()
  await draw(on, 'Ask first')
  // The person at the start is asked before the first phase runs.
  on.pick(on.item('human')[0])
  on.type('Human prompt', 'Which topic?')
  await on.press('Save')
  w.machines.script(report('One.'), report('Two.'), report('Three.'))
  await on.press('Run workflow')
  await on.press('Run')
  await on.settle(1000)

  await on.settle()
  await on.settle()
  const card = on.one('wp-cards')
  assert.ok(card.textContent.includes('Which topic?'))
  assert.equal(on.one('wp-run').querySelectorAll('pre').length, 0)
  const field = card.all().find(node => node.tag === 'textarea' || node.tag === 'input')
  field.value = 'Tides'
  field.dispatch('input')
  on.document.view()
  await on.settle()
  on.button('Send').click()
  await on.settle(1000)
  await on.settle(1000)
  assert.deepEqual(
    on
      .one('wp-run')
      .querySelectorAll('li')
      .map(step => step.querySelector('pre')?.textContent),
    ['Tides', 'One.', 'Two.', 'Three.']
  )
})

test('empty, loading, offline and stale states, keyboard, 320 px and wide', async () => {
  // Loading: one status with its label while the list is read, and then the empty library.
  let give
  const empty = await page({hold: new Promise(done => (give = done))})
  const waiting = empty
    .all()
    .filter(node => node.getAttribute('role') === 'status' && node.className.startsWith('luma-skeleton'))
  assert.deepEqual(
    waiting.map(node => node.getAttribute('aria-label')),
    ['Loading workflows']
  )
  give()
  await flush()
  assert.equal(empty.one('luma-skeleton'), undefined)
  assert.equal(empty.one('library-blank').querySelector('h2').textContent, 'No workflows yet')
  assert.equal(empty.one('library-blank').hidden, false)

  const on = await page({
    items: [head('w1', 'Morning', {mode: 'drawn', steps: 1})],
    read: {w1: saved('w1', 'Morning')},
    answers: {'workflows.save': () => refusal('stale_revision', 'base')}
  })
  // Keyboard: Enter on the row opens it with the focus in the name, and the way back gives the row the focus.
  const row = on.one('luma-row')
  on.one('wp-shelf').dispatch('keydown', {key: 'Enter', target: row})
  await flush()
  assert.equal(on.document.activeElement, on.field('Name'))
  await on.press('Cancel')
  assert.equal(on.document.activeElement, on.one('luma-row'))
  await on.press('Edit')

  // Stale: the save is refused, the page keeps what was typed and offers the newest.
  on.type('Name', 'Evening')
  await on.press('Save')
  assert.ok(on.one('wp-alert').textContent.startsWith('This workflow was changed somewhere else.'))
  assert.equal(on.field('Name').value, 'Evening')
  await on.press('Load the newest')
  assert.equal(on.field('Name').value, 'Morning')

  // Offline: the page says so, what stands stays, and nothing can be sent.
  on.type('Name', 'Evening')
  on.state.online = false
  on.mounted.update({devices})
  assert.equal(on.one('wp-offline').hidden, false)
  assert.equal(on.field('Name').value, 'Evening')
  assert.deepEqual(
    ['Save', 'Run workflow'].map(text => on.button(text).disabled),
    [true, true]
  )
  on.state.online = true
  on.mounted.update({devices})
  assert.equal(on.one('wp-offline').hidden, true)
  assert.equal(on.button('Save').disabled, false)
})

test('the page asks for nothing of the note list or of old runs before they are opened', async () => {
  const run = {
    operation: 'op_9',
    run: 'run_9',
    revision: 1,
    state: 'reported',
    reason: null,
    chat: 'c',
    draftedBy: null
  }
  const steps = [
    {
      index: 0,
      title: 'Look it up',
      machine: ids.desk,
      provider: 'claude',
      state: 'reported',
      reply: {author, text: 'It is there.', length: 12, rest: null},
      items: [],
      operation: 'op_10'
    }
  ]
  const on = await page({
    items: [head('w1', 'Morning', {mode: 'drawn', steps: 1})],
    read: {w1: saved('w1', 'Morning', {runs: [run]})},
    answers: {'workflows.run': () => ({steps})}
  })
  // The card reads its workflow, and nothing of a run.
  assert.deepEqual(on.asked(), ['workflows.list', 'workflows.recordings', 'workflows.read'])

  on.all()
    .find(node => node.dataset.run === 'op_9')
    .click()
  await flush()
  assert.deepEqual(on.asked(), ['workflows.list', 'workflows.recordings', 'workflows.read', 'workflows.run'])
  assert.deepEqual(on.calls.at(-1)[1], {operation: 'op_9'})
  assert.equal(on.one('wp-run').querySelector('pre').textContent, 'It is there.')
})

test('a draft that stands on the host opens with every step and is saved from the page as a workflow', async t => {
  const w = await graphWorld(t)
  const steps = [
    {title: 'Read', instructions: 'Read the report.', machine: ids.desk, provider: 'claude'},
    {title: 'Write', instructions: 'Write the summary.', machine: ids.laptop, provider: 'codex'}
  ]
  await w.start('automations.draft', {name: 'Weekly numbers', steps})
  const draft = w.view.rows('drafts').find(row => row.body.steps)
  assert.ok(draft)

  const on = pageOver(w, 'app')
  await on.settle()
  on.mounted.update({devices}, {id: draft.id})
  await on.settle()
  const review = on.one('wp-review')
  assert.equal(review.querySelector('h3').textContent, 'Drafted by You')
  assert.deepEqual(
    review.querySelectorAll('pre').map(node => node.textContent),
    ['Read the report.', 'Write the summary.']
  )
  assert.equal(on.field('Name').value, 'Weekly numbers')
  await on.press('Save')
  const row = w.view.rows('automations').find(one => one.title === 'Weekly numbers')
  assert.deepEqual(
    row.body.nodes.filter(node => node.kind === 'step').map(node => [node.machine, node.provider, node.instructions]),
    [
      [ids.desk, 'claude', 'Read the report.'],
      [ids.laptop, 'codex', 'Write the summary.']
    ]
  )
  assert.equal(w.view.row('drafts', draft.id) ?? null, null)
  assert.equal(on.field('Name'), undefined)
})

test('a paused draft comes back with its words after the page was left and opened again', async () => {
  const on = await page()
  const dialogs = () => on.all().filter(node => node.tag === 'dialog')
  await on.press('New workflow')
  on.type('Name', 'Weekly review')
  dialogs()[0].dispatch('cancel')
  await flush()
  assert.equal(dialogs().length, 0)

  on.mounted.park()
  on.mounted.update({devices})
  await on.press('New workflow')
  assert.equal(on.field('Name').value, 'Weekly review')
  // An editor that stands open when the page is left is there again on the way back.
  on.mounted.park()
  assert.equal(dialogs().length, 0)
  on.mounted.update({devices})
  assert.equal(on.field('Name').value, 'Weekly review')
  on.mounted.dispose()
})
