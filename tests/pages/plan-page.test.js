// The page of goals and schedules (Contract 5.18), in a document of the tests, over a client that records what it
// is asked and answers in the forms of the door (Contract 5.18, 7).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {load} from '../../web/plan-page.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const ZONE = 'Europe/Berlin'
const timing = (more = {}) => ({
  cadence: 'daily',
  firstAt: '2027-03-27T01:30:00.000Z',
  timeZone: ZONE,
  minutes: null,
  ...more
})
const owner = {kind: 'owner', id: 'a', label: 'none'}
const head = (id, kind, title, more) => ({
  id,
  kind,
  title,
  author: owner,
  draftedBy: null,
  revision: 3,
  withheld: false,
  hold: null,
  next: null,
  kept: false,
  ...more
})
const schedule = (id, body = {}, more = {}) => ({
  ...head(id, 'schedule', 'Plants', more),
  body: {
    requester: owner,
    automation: null,
    timing: timing(),
    missed: 'latest',
    overlap: 'skip',
    template: {
      action: 'luma.ask',
      input: {text: 'Water the plants', references: [], machine: 'mac'},
      pin: null,
      budget: null
    },
    status: 'active',
    reason: null,
    consent: {by: owner, at: '2027-03-01T00:00:00.000Z'},
    reviewed: null,
    ceiling: null,
    exact: null,
    was: null,
    removed: null,
    ...body
  },
  marks: {last: null, from: null, pending: null, cancelled: [], history: [], ...more.marks}
})
const attempt = (n, state, evidence = []) => ({
  attempt: n,
  operation: 'op_' + n,
  state,
  spent: {calls: n, input: 100 * n, output: 10 * n},
  evidence
})
const goal = (id, body = {}, state = {}, more = {}) => ({
  ...head(id, 'goal', 'Tidy the notes', more),
  body: {
    requester: owner,
    automation: null,
    brief: 'Tidy the notes',
    evidence: null,
    references: [],
    machine: 'mac',
    pin: null,
    budget: null,
    deadline: null,
    chat: 'chat_1',
    attempt: 1,
    status: 'planned',
    reason: null,
    reviewed: null,
    classic: null,
    was: null,
    removed: null,
    ...body
  },
  state: {status: body.status ?? 'planned', run: null, attempts: [], left: null, hold: more.hold ?? null, ...state}
})
const receipt = (action, more = {}) => ({action, outcome: 'done', proof: 'read-back', target: {kind: 'note'}, ...more})
const pin = {machine: 'm1', provider: 'ollama', model: null, effort: null, mode: null}
const choice = (name, value, level) => ({
  name,
  pin: value,
  level,
  explained: value ? {available: true, reason: null, route: null} : null
})
const providers = choices => ({
  on: true,
  own: 'm1',
  machines: [
    {
      id: 'm1',
      name: 'Desk Mac',
      platform: 'macos',
      online: true,
      hosts: true,
      shared: false,
      seenAt: 0,
      providers: [
        {
          provider: 'ollama',
          label: 'Ollama',
          type: 'local',
          state: {found: 'yes', ready: 'yes', allowed: 'yes', available: 'yes'},
          reason: null,
          holds: ['reasoning-only'],
          modes: [],
          efforts: [],
          to: 'to_ollama',
          program: null
        }
      ]
    }
  ],
  choices,
  features: []
})
const card = handoff => ({
  handoff,
  digest: 'sha256:a',
  state: 'open',
  decision: null,
  choice: null,
  text: null,
  card: {
    v: 1,
    title: 'Send the report',
    label: null,
    agent: null,
    action: 'notes.save',
    target: null,
    reads: 'You',
    machine: null,
    provider: null,
    model: null,
    effort: null,
    mode: null,
    ceiling: {calls: 0, wallMs: 0, outputBytes: 0, hold: 'none'},
    bytes: 5,
    patch: null,
    text: 'hello',
    fields: [],
    files: [],
    addresses: [],
    choices: [],
    references: [],
    chatRevision: 0,
    control: 'press',
    expires: 0
  }
})
const done = {state: 'done', problem: null, data: []}

// replies: what an entry answers, a value or a function of its input. state.items is what the list door holds.
async function page({
  route = 'schedules',
  items = [],
  replies = {},
  restored = null,
  go = () => {},
  view = 10_000,
  universe,
  ...options
} = {}) {
  const document = fakeDocument(),
    calls = [],
    state = {items, restored}
  let made = 0
  const defaults = {
    'workflows.schedules': () => ({items: state.items, next: null, restored: state.restored}),
    'workflows.goals': () => ({items: state.items, next: null, restored: state.restored}),
    'workflows.slots': {slots: [], notes: []},
    'workflows.list': {items: [], next: null},
    'providers.list': providers([]),
    'providers.models': {items: [], next: null},
    'providers.choose': {choices: []},
    'agents.guard': {sentences: []}
  }
  const shell = {
    surface: 'app',
    engine: {
      surface: 'app',
      async call(entry, input) {
        calls.push([entry, input])
        const reply = replies[entry] ?? defaults[entry] ?? done
        const value = typeof reply === 'function' ? reply(input, state) : reply
        if (value instanceof Error) throw value
        return structuredClone(value)
      },
      answer: async () => done
    },
    ...(universe && {universe}),
    state: () => ({devices: [{id: 'm1', name: 'Desk Mac'}]}),
    go,
    toast() {},
    // The dialog of the shell: what it is given stands in the page until it is closed.
    modal: element => {
      document.body.append(element)
      return () => element.remove()
    }
  }
  const product = await load({
    route,
    clock: scripted({at: 0}),
    locale: 'en-GB',
    zone: 'UTC',
    uuid: () => 'key-' + ++made,
    ...options
  })
  // The box that the list measures: a view this high, over rows of 100.
  const height = view
  document.box = node => ({height: node.className === 'luma-row' ? 100 : 0})
  const mounted = product.mount(document.body, shell)
  await flush()
  // The list is measured once it stands in the page: the watch of sizes of this document never fires by itself.
  const scroller = document.body.all().find(node => node.className === 'luma-list')
  if (scroller) {
    Object.assign(scroller, {clientHeight: height, scrollTop: 0})
    scroller.dispatch('scroll')
    await flush()
  }
  const nodes = () => document.body.all()
  const find = key => nodes().find(node => node.dataset.key === key)
  return {
    document,
    mounted,
    calls,
    state,
    nodes,
    find,
    card: id => nodes().find(node => node.id === id),
    text: () => document.body.textContent,
    asked: entry => calls.filter(call => call[0] === entry).map(call => call[1]),
    // What the page sent through start, without the wait and the review that every save has.
    sent: () =>
      calls
        .filter(call => call[0] === 'start')
        .map(([, {action, input, key, base}]) =>
          base === undefined ? {action, input, key} : {action, input, key, base}
        ),
    async press(key) {
      assert.ok(find(key), 'no control ' + key)
      find(key).click()
      await flush()
    },
    async fill(key, value) {
      const node = find(key)
      assert.ok(node, 'no field ' + key)
      node.value = value
      node.dispatch(node.tag === 'select' ? 'change' : 'input')
      await flush()
    }
  }
}

const SLOTS = ['2027-03-27T01:30:00.000Z', '2027-03-28T01:30:00.000Z', '2027-03-29T00:30:00.000Z']

test('a clock change among the next slots is said in words', async () => {
  const back = '2027-10-31T00:30:00.000Z'
  const at = await page({
    items: [schedule('s1')],
    replies: {
      'workflows.slots': {
        slots: [...SLOTS, back],
        notes: [
          {slot: SLOTS[1], change: 'forward', wall: '03:30'},
          {slot: back, change: 'back', wall: '02:30'}
        ]
      }
    }
  })
  await at.press('open:s1')
  assert.deepEqual(at.asked('workflows.slots'), [{timing: timing(), count: 5}])
  assert.match(at.text(), /The clocks go forward that day, so it runs at 03:30\./)
  assert.match(at.text(), /02:30 comes twice that day\. It runs the first time\./)
  // The slot stands in the time of its own zone, whatever zone the page runs in.
  assert.match(at.text(), /Sun, 28 Mar 2027, 03:30/)
})

test('create leaves it paused, Activate shows what is allowed and then turns it on', async () => {
  const made = schedule('s9', {status: 'paused', consent: null}, {revision: 1, title: 'Morning'})
  const at = await page({
    replies: {
      start: (input, state) => {
        if (input.input.op === 'create') state.items = [made]
        if (input.action === 'workflows.activate') state.items = [schedule('s9', {}, {revision: 2, title: 'Morning'})]
        return done
      }
    }
  })
  await at.press('new')
  await at.fill('f:name', 'Morning')
  await at.fill('f:text', 'Water the plants')
  await at.fill('f:first', '2027-03-27T02:30')
  await at.fill('f:zone', ZONE)
  assert.match(at.text(), /Save draft keeps it paused/)
  // Save draft starts nothing.
  await at.press('draft')
  assert.deepEqual(at.sent(), [
    {
      action: 'schedules.change',
      input: {
        op: 'create',
        name: 'Morning',
        timing: {cadence: 'once', firstAt: '2027-03-27T01:30:00.000Z', timeZone: ZONE},
        template: {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: 'm1'}},
        missed: 'latest'
      },
      key: 'key-1'
    }
  ])
  assert.match(at.text(), /It is paused until you activate it\./)
  assert.match(at.card('schedule-s9').textContent, /Paused/)

  await at.press('open:s9')
  await at.press('activate:s9')
  // What a yes allows stands there before anything is sent.
  assert.equal(at.sent().length, 1)
  assert.match(at.text(), /Every day, by the clock of Europe\/Berlin/)
  assert.match(at.text(), /It asks Luma: “Water the plants”/)
  assert.match(at.text(), /It can use everything Luma can use now/)
  assert.match(at.text(), /A step that needs you still waits for your answer\./)
  assert.equal(at.document.activeElement, at.find('on:s9'))
  await at.press('on:s9')
  assert.deepEqual(at.sent()[1], {
    action: 'workflows.activate',
    input: {schedule: 's9', on: true},
    key: 'key-2',
    base: 1
  })
  assert.match(at.card('schedule-s9').textContent, /Active/)
})

test('a held schedule says why, after a restore with the date of the backup, and Review lifts it. Rows kept from a removed device stand in a list of their own and cannot be started', async () => {
  const kept = schedule(
    'old',
    {removed: {device: 'm1', at: '2027-02-01T09:00:00.000Z'}},
    {title: 'From the laptop', kept: true}
  )
  const at = await page({
    items: [schedule('s1', {status: 'paused', reason: 'restored'}, {hold: 'restored'}), kept],
    restored: {backupAt: '2027-03-20T10:00:00.000Z'}
  })
  await at.press('open:s1')
  assert.match(at.text(), /On hold\. Luma was restored from a backup of Sat, 20 Mar 2027, 10:00\./)
  // Consent alone is given by activating: a hold of another kind has its review and no Activate.
  assert.equal(at.find('activate:s1'), undefined)
  assert.equal(at.find('now:s1'), undefined)
  await at.press('review:s1')
  assert.deepEqual(at.sent(), [
    {action: 'schedules.change', input: {schedule: 's1', op: 'review', hold: 'restored'}, key: 'key-1', base: 3}
  ])

  // One list, and the words of the kept rows stand between the two kinds.
  const rows = at.nodes().filter(node => node.className === 'luma-row')
  assert.deepEqual(
    rows.map(row => row.dataset.key),
    ['s1', 'kept', 'old']
  )
  assert.equal(rows[1].textContent, 'Kept from a removed device')
  const asked = at.asked('workflows.slots').length
  await at.press('open:old')
  assert.match(at.text(), /Kept from Desk Mac, which was removed on Mon, 1 Feb 2027, 09:00\. It cannot be started\./)
  for (const key of ['activate:old', 'now:old', 'edit:old', 'pause:old']) assert.equal(at.find(key), undefined, key)
  assert.equal(at.asked('workflows.slots').length, asked)
})

test('skip and undo of a skip, the missed ones, and the one that waits on a card', async () => {
  const line = (slot, what, more = {}) => ({
    occurrence: 'occ',
    slot,
    at: slot,
    operation: null,
    what,
    code: null,
    ...more
  })
  const marks = {
    cancelled: [SLOTS[1]],
    history: [
      line('2027-03-24T01:30:00.000Z', 'missed'),
      line('2027-03-25T01:30:00.000Z', 'skipped', {code: 'limit_reached'}),
      line('2027-03-26T01:30:00.000Z', 'ran', {operation: 'op_ran'})
    ]
  }
  const at = await page({
    items: [schedule('s1', {}, {marks})],
    replies: {
      'workflows.slots': {slots: SLOTS, notes: []},
      inspect: {state: 'waiting', problem: null, data: [{kind: 'card', value: card('hand_1')}]}
    }
  })
  await at.press('open:s1')
  assert.match(at.text(), /Missed: Wed, 24 Mar 2027, 02:30/)
  assert.match(at.text(), /Skipped: Thu, 25 Mar 2027, 02:30, because the run before it had not ended/)
  assert.deepEqual(at.asked('inspect'), [{operation: 'op_ran', wait: 0}])
  assert.match(at.text(), /Waits for you\. It goes on when you have answered\./)
  assert.match(at.text(), /Send the report/)

  // The cancelled slot has its undo, every other one its skip.
  assert.equal(at.find('skip:s1:' + SLOTS[1]), undefined)
  await at.press('skip:s1:' + SLOTS[0])
  await at.press('unskip:s1:' + SLOTS[1])
  assert.deepEqual(
    at.sent().map(sent => [sent.action, sent.input, sent.base]),
    [
      ['schedules.change', {schedule: 's1', op: 'skip', slot: SLOTS[0]}, 3],
      ['schedules.change', {schedule: 's1', op: 'unskip', slot: SLOTS[1]}, 3]
    ]
  )
  // The card kept its place through every draw: one card for one handoff.
  assert.equal(at.text().split('Send the report').length - 1, 1)
})

test('stop a goal, resume it, see what is left and the evidence of both attempts, accept', async () => {
  const budget = {calls: 10, input: 2000, output: null}
  const first = attempt(1, 'failed', [receipt('notes.save')])
  const running = goal(
    'g1',
    {status: 'active', budget, attempt: 2, evidence: 'A list of the notes that moved'},
    {attempts: [first, attempt(2, 'running')], left: {calls: 7, input: 1700, output: null}, run: 'run_2'}
  )
  const stopped = goal(
    'g1',
    {status: 'stopped', budget, attempt: 2},
    {
      attempts: [first, attempt(2, 'stopped', [receipt('files.write', {proof: null, target: {kind: 'file'}})])],
      left: {calls: 7, input: 1700, output: null},
      run: 'run_2'
    },
    {revision: 4}
  )
  const at = await page({
    route: 'goals',
    items: [running],
    replies: {
      start: (input, state) => {
        if (input.input.op === 'stop') state.items = [stopped]
        return done
      }
    }
  })
  await at.press('open:g1')
  assert.match(at.card('goal-g1').textContent, /In progress/)
  // While an attempt runs it is neither accepted nor begun anew.
  assert.equal(at.find('accept:g1'), undefined)
  assert.equal(at.find('resume:g1'), undefined)
  await at.press('stop:g1')
  assert.deepEqual(at.sent(), [{action: 'goals.change', input: {goal: 'g1', op: 'stop'}, key: 'key-1', base: 3}])
  assert.deepEqual(at.asked('stop'), [{operation: 'op_2'}])

  assert.match(at.text(), /Left: 7 calls, 1700 input tokens\. Budget: 10 calls, 2000 input tokens\./)
  assert.match(at.text(), /Checked before each attempt\. One attempt can go over it\./)
  assert.match(at.text(), /that figure is missing/)
  assert.match(at.text(), /Attempt 1 Failed\. Used 1 calls, 100 input tokens, 10 output tokens\./)
  assert.match(at.text(), /notes\.save · done · proof: read-back · note/)
  assert.match(at.text(), /Attempt 2 Stopped\./)
  assert.match(at.text(), /files\.write · done · file/)

  await at.press('resume:g1')
  assert.deepEqual(at.asked('workflows.goal'), [{goal: 'g1', op: 'resume'}])
  await at.press('accept:g1')
  assert.deepEqual(at.sent()[1], {
    action: 'goals.change',
    input: {goal: 'g1', op: 'accept'},
    key: 'key-2',
    base: 4
  })
})

test('the choice of provider shows its level, and a change ends the consent with a sentence', async () => {
  const saved = await page({
    items: [schedule('s1')],
    replies: {'providers.list': providers([choice('route.automation.s1', pin, 'saved')])}
  })
  await saved.press('open:s1')
  assert.match(saved.text(), /It holds for every step of this schedule\./)
  assert.match(saved.text(), /Chosen for this one\./)

  const at = await page({
    items: [schedule('s1')],
    replies: {
      'providers.list': providers([
        choice('route.role.reasoning-only', pin, 'role'),
        choice('route.feature.automations.schedule', pin, 'feature')
      ])
    }
  })
  await at.press('open:s1')
  assert.match(at.text(), /Follows the choice for Schedules\./)
  assert.doesNotMatch(at.text(), /your consent has ended/)

  // The picker is that of the provider settings, under the whole name of the setting.
  const picker = at.find('scoped:provider')
  picker.value = 'm1/ollama'
  picker.dispatchEvent({type: 'change', bubbles: true})
  await flush()
  assert.deepEqual(at.asked('providers.choose'), [{name: 'route.automation.s1', value: pin}])
  assert.match(at.text(), /You changed the provider, so your consent has ended\. Activate it again\./)
  await at.press('again:s1')
  assert.ok(at.find('on:s1'))
  await at.press('on:s1')
  assert.deepEqual(at.sent()[0].input, {schedule: 's1', on: true})
})

test('keyboard, 320 px and wide, back to the same place', async () => {
  const at = await page({
    items: [schedule('s1'), schedule('s2', {}, {title: 'Backup'})],
    replies: {'workflows.slots': {slots: SLOTS, notes: []}}
  })
  await at.press('open:s2')
  await at.press('new')
  // Every control is a native one, which a keyboard reaches and works.
  const acting = at.nodes().filter(node => node.listeners.click || node.listeners.change || node.listeners.input)
  assert.ok(acting.length > 10)
  for (const node of acting.filter(node => node.className !== 'pp-picker'))
    assert.match(node.tag, /^(button|select|input|textarea)$/)
  await at.press('cancel')
  assert.equal(at.document.activeElement, at.find('new'))

  at.find('skip:s2:' + SLOTS[1]).focus()
  const reads = at.asked('workflows.schedules').length
  at.mounted.park()
  at.document.activeElement = null
  at.mounted.update({})
  // The open row and the control that had the focus stand as they were, at once and after the list was read again.
  assert.equal(at.document.activeElement, at.find('skip:s2:' + SLOTS[1]))
  await flush()
  assert.equal(at.asked('workflows.schedules').length, reads + 1)
  assert.equal(at.find('open:s2').attributes['aria-expanded'], 'true')
  assert.equal(at.find('open:s1').attributes['aria-expanded'], 'false')
  assert.equal(at.document.activeElement, at.find('skip:s2:' + SLOTS[1]))

  const style = readFileSync(new URL('../../web/plan-page.css', import.meta.url), 'utf8')
  // One column that cannot push the page wider than 320 px, and two beside each other where there is room.
  assert.match(style, /\.plan-page\{[^}]*flex-direction:column[^}]*min-width:0/)
  assert.match(style, /overflow-wrap:anywhere/)
  assert.match(style, /@media\(min-width:\d+px\)/)
  assert.match(style, /:focus-visible/)
})

test('no page shows the choice of a drawn workflow while drawn is off', async () => {
  const flows = {
    items: [
      {id: 'w1', title: 'Drawn one', mode: 'drawn', steps: 2},
      {id: 'w2', title: 'Written one', mode: 'instructions', steps: 1}
    ],
    next: null
  }
  const options = key => at => at.find(key)?.childNodes.map(option => option.value)

  const schedules = await page({replies: {'workflows.list': flows}})
  await schedules.press('new')
  assert.equal(schedules.find('f:what'), undefined)
  assert.deepEqual(schedules.asked('workflows.list'), [])
  assert.doesNotMatch(schedules.text(), /Drawn one/)

  const goals = await page({route: 'goals', replies: {'workflows.list': flows}})
  await goals.press('new')
  assert.deepEqual(options('f:workflow')(goals), ['', 'w2'])
  assert.doesNotMatch(goals.text(), /Drawn one/)

  // With the switch on, both forms offer it.
  const on = await page({drawn: true, replies: {'workflows.list': flows}})
  await on.press('new')
  assert.deepEqual(options('f:what')(on), ['', 'w1', 'w2'])
  const goalsOn = await page({route: 'goals', drawn: true, replies: {'workflows.list': flows}})
  await goalsOn.press('new')
  assert.deepEqual(options('f:workflow')(goalsOn), ['', 'w1', 'w2'])
})

test('a schedule with a ceiling says what it uses, names the tools of today that v1 does not have, and one press on Allow everything Luma can use now lifts it', async () => {
  const ceiling = {
    actions: ['files.read', 'notes.search'],
    device: null,
    task: null,
    left: ['mcp.github.search', 'old.tool']
  }
  const at = await page({items: [schedule('s1', {ceiling})]})
  await at.press('open:s1')
  assert.match(at.text(), /Uses what it could use before the update\./)
  assert.match(at.text(), /mcp\.github\.search/)
  assert.match(at.text(), /old\.tool/)
  // What the yes allows stands beside the button, on a schedule that is active too.
  assert.match(at.text(), /It can use everything Luma can use now/)
  assert.equal(at.find('lift:s1').textContent, 'Allow everything Luma can use now')
  await at.press('lift:s1')
  assert.deepEqual(at.sent(), [
    {action: 'workflows.activate', input: {schedule: 's1', on: true}, key: 'key-1', base: 3}
  ])
})

test('a schedule with exact says that it runs its command without asking, and the editor says before a save that it will ask from then on', async () => {
  const at = await page({items: [schedule('s1', {exact: {device: 'mac'}})]})
  await at.press('open:s1')
  assert.match(at.text(), /Runs this exact command without asking you\./)
  assert.doesNotMatch(at.text(), /After this save it asks you/)
  await at.press('edit:s1')
  assert.match(
    at.text(),
    /Until now it runs its exact command without asking you\. After this save it asks you before it does\./
  )
  assert.deepEqual(at.sent(), [])
  // A first time that was not touched goes back as it stood.
  await at.press('save')
  assert.deepEqual(at.sent()[0].input.timing, {cadence: 'daily', firstAt: timing().firstAt, timeZone: ZONE})
  assert.deepEqual([at.sent()[0].input.op, at.sent()[0].base], ['edit', 3])
})

test('a seed opens the form, and its machine and references reach the input', async () => {
  const note = {v: 1, kind: 'note', workspace: 'ws', id: 'n1', universe: null, revision: 2, sub: null, label: 'Plan'}
  const chip = reference => Object.assign(fakeDocument().createElement('span'), {textContent: reference.label})
  const at = await page({route: 'goals', chip})
  at.mounted.update({}, {draft: {text: 'Call the plumber', references: [note]}})
  await flush()
  assert.equal(at.find('f:brief').value, 'Call the plumber')
  assert.deepEqual(at.sent(), [])
  await at.press('save')
  const {input} = at.sent()[0]
  assert.equal(input.brief, 'Call the plumber')
  assert.equal(input.machine, 'm1')
  assert.deepEqual(input.references, [{kind: 'note', id: 'n1', revision: 2}])
})

test('an edit of a simple schedule changes its name and time and leaves its command', async () => {
  const today = {brief: 'Start a timer', target: 'm1', steps: []}
  const at = await page({items: [schedule('s1', {template: {action: 'classic', today}})]})
  await at.press('open:s1')
  await at.press('edit:s1')
  assert.match(at.text(), /Start a timer/)
  assert.equal(at.find('f:text'), undefined)
  await at.fill('f:name', 'Evening')
  await at.press('save')
  assert.deepEqual(at.sent()[0].input, {
    schedule: 's1',
    op: 'edit',
    name: 'Evening',
    timing: {cadence: 'daily', firstAt: timing().firstAt, timeZone: ZONE}
  })
})

test('an earlier run and an attempt with a chat open it', async () => {
  for (const [route, item, id] of [
    [
      'schedules',
      schedule('s1', {}, {marks: {history: [{what: 'ran', operation: 'op_1', chat: 'chat_7', at: SLOTS[0]}]}}),
      's1'
    ],
    ['goals', goal('g1', {status: 'active'}, {attempts: [{...attempt(1, 'done'), chat: 'chat_7'}]}), 'g1']
  ]) {
    const went = []
    const at = await page({route, items: [item], go: (...to) => went.push(to)})
    await at.press('open:' + id)
    await at.press('chat:op_1')
    assert.deepEqual(went, [['chat', 'chat_7']])
  }
})

test('one press of Create schedule or Start goal saves it and starts exactly what the dialog showed', async () => {
  const made = schedule('s9', {status: 'paused', consent: null}, {revision: 1, title: 'Morning'})
  const at = await page({
    replies: {
      start: (input, state) => {
        if (input.input.op === 'create') state.items = [made]
        return done
      }
    }
  })
  await at.press('new')
  await at.fill('f:text', 'Water the plants')
  await at.fill('f:cadence', 'daily')
  await at.fill('f:zone', ZONE)
  await at.fill('f:first', '2027-03-27T02:30')
  assert.match(at.text(), /Every day, by the clock of Europe\/Berlin/)
  assert.match(at.text(), /It asks Luma: “Water the plants” It runs on Desk Mac\./)
  assert.match(at.text(), /It can use everything Luma can use now/)
  made.body.template.input.machine = 'm1'
  await at.press('save')
  assert.deepEqual(
    at.sent().map(sent => [sent.action, sent.input.op ?? sent.input, sent.base]),
    [
      ['schedules.change', 'create', undefined],
      ['workflows.activate', {schedule: 's9', on: true}, 1]
    ]
  )

  // A row that is not what was shown is left alone, and the person is told.
  const other = await page({
    replies: {
      start: (input, state) => {
        state.items = [made]
        return done
      }
    }
  })
  await other.press('new')
  await other.fill('f:text', 'Something else')
  await other.press('save')
  assert.equal(other.sent().length, 1)
  assert.match(other.text(), /Saved, but it was not turned on\./)

  const planned = goal('g9', {brief: 'Sort the files', machine: 'm1'}, {}, {revision: 1})
  const goals = await page({
    route: 'goals',
    replies: {
      start: (input, state) => {
        state.items = [planned]
        return done
      }
    }
  })
  await goals.press('new')
  await goals.fill('f:brief', 'Sort the files')
  await goals.press('save')
  assert.deepEqual(goals.asked('workflows.goal'), [{goal: 'g9', op: 'start'}])
})

test('a new schedule names the machine that it runs on, and never its ID', async () => {
  const own = '7a7a637d-de2d-4825-9b5e-a944fffb9d24'
  const listed = {...providers([]), own, machines: [{id: own, name: 'This Mac', online: true}]}
  const at = await page({replies: {'providers.list': listed}})
  at.mounted.update({}, {draft: {text: 'Water the plants', references: []}})
  await flush()
  const said = at.document.body.textContent
  assert.match(said, /Run on This Mac/)
  assert.doesNotMatch(said, /7a7a637d/)
})

test('a star of the map opens its row', async () => {
  const at = await page({route: 'goals', items: [goal('g1')]})
  at.mounted.update({}, {open: 'g1'})
  await flush()
  assert.equal(at.find('open:g1').attributes['aria-expanded'], 'true')
})

test('only the rows in view are in the page, a focused one stays, and a seed brings its row in', async () => {
  const items = Array.from({length: 100}, (_, n) => schedule('s' + n))
  const at = await page({items, view: 400})
  const rows = () => at.nodes().filter(node => node.className === 'luma-row')
  assert.ok(rows().length < 20, rows().length + ' rows')
  assert.equal(rows()[0].getAttribute('aria-setsize'), 100)
  assert.equal(at.find('open:s90'), undefined)
  const scroller = at.nodes().find(node => node.className === 'luma-list')
  at.find('open:s0').focus()
  scroller.scrollTop = 6000
  scroller.dispatch('scroll')
  await flush()
  assert.ok(at.find('open:s0'), 'the focused row left the page')
  assert.ok(rows().some(row => Number(row.getAttribute('aria-posinset')) > 30))
  at.mounted.update(null, {open: 's90'})
  await flush()
  assert.equal(at.document.activeElement, at.find('open:s90'))
})

test('an address that names a schedule that is gone says so, over the list', async () => {
  const at = await page({items: [schedule('s1')]})
  at.mounted.update({}, {open: 'rowGone'})
  await flush()
  assert.match(at.text(), /That schedule is not here\. It may have been deleted\./)
})

test('the rows are those of the chosen Universe, with what is held and what names a deleted one', async () => {
  let chosen = 'work'
  const listeners = new Set()
  const universe = {id: () => chosen, all: () => [], show() {}, on: run => (listeners.add(run), () => {})}
  const items = [
    schedule('a', {}, {universe: 'work'}),
    schedule('b', {}, {universe: 'home'}),
    schedule('c', {}, {universe: 'home', hold: 'consent'}),
    schedule('d', {}, {universe: 'gone', away: true})
  ]
  const view = await page({items, universe})
  const rows = () => ['a', 'b', 'c', 'd'].filter(id => view.card('schedule-' + id))
  assert.deepEqual(rows(), ['a', 'c', 'd'])
  assert.match(view.card('schedule-d').textContent, /Its Universe is deleted/)
  chosen = 'home'
  for (const run of listeners) run()
  await flush()
  assert.deepEqual(rows(), ['b', 'c', 'd'])
})

test('a schedule that waits on a card shows in another Universe, with that name', async () => {
  const universe = {id: () => 'work', all: () => [{id: 'home', name: 'Home'}], show() {}, on: () => () => {}}
  const items = [schedule('a', {}, {universe: 'home', waits: 'op_1'}), schedule('b', {}, {universe: 'home'})]
  const view = await page({items, universe})
  assert.equal(view.card('schedule-b'), undefined)
  assert.match(view.card('schedule-a').textContent, /Waits for you.*Home/)
})
