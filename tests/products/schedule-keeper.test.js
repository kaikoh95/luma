// Contract 5.18, 5: the keeper over the real engine, gate, journal and rows of the small world. The host is a stand-in
// with the fields that the keeper uses, and its doors shut as those of Contract 4E do.
import assert from 'node:assert/strict'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {refusal} from '../../hub/engine-contract.js'
import {createKeeper} from '../../hub/schedule-keeper.js'
import {createWorkspace} from '../../hub/workspace.js'
import {textRow} from '../support/journal-entries.js'
import {createWorld, ids} from '../support/world.js'

const minute = 60000,
  hour = 60 * minute
const parse = text => Temporal.Instant.from(text).epochMilliseconds
const monday = parse('2026-11-30T00:00:00.000Z')
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const words = 'Water the plants'
const template = {action: 'luma.ask', input: {text: words, references: [], machine: ids.coordinator}}
// The two model calls of a run that reads a page. Here that needs the owner's press, so the run waits on a card of
// the usual length for as long as a test wants.
const address = 'https://plants.example.com/'
const reading = [
  {use: [{name: 'look_up', input: {kind: 'tool', id: 'web.read'}}]},
  {use: [{name: 'web_read', input: {address}}]}
]
const carded = {
  lines: Array.from({length: 6}, () => reading).flat(),
  pages: {[address]: {text: 'Water them on Mondays.'}},
  reviews: {'web.read': {connection: 'press', owner: 'press'}}
}
const lines = () => Array.from({length: 12}, () => ({text: 'Watered.'}))

// The host as the keeper sees it, over the engine that runs now.
function hostOf(w) {
  const {parts} = w
  let shut = false
  const offline = () => Promise.resolve(refusal('coordinator_offline'))
  const entry = name => call => (shut ? offline() : parts.contract[name](call))
  const host = {
    machine: ids.coordinator,
    parts,
    view: parts.journal.view,
    inside: {workspace: ids.workspace, account: ids.account},
    stamp: channel => (shut ? {ok: false, code: 'coordinator_offline'} : parts.stamp(channel)),
    contract: {start: entry('start'), inspect: entry('inspect')},
    workspace: {
      ...createWorkspace({
        journal: parts.journal,
        clock: w.clock,
        newId: w.newId,
        workspace: ids.workspace,
        account: ids.account,
        keys: null
      })
    },
    drain: () => void (shut = true),
    resume: () => void (shut = false)
  }
  return host
}

async function keeperWorld(t, options = {}) {
  const w = await createWorld({lines: lines(), ...options})
  t.after(() => w.close())
  const offered = w.parts.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)
  let host = hostOf(w),
    made = 0
  const keepers = []
  const keeper = (more = {}) => {
    const one = createKeeper({host, clock: w.clock, ...more})
    keepers.push(one)
    return one
  }
  t.after(() => keepers.forEach(one => one.close()))
  const keep = async (action, input, base = null) => {
    const command = {
      operation: 'op_test_' + ++made,
      requester: w.owner.requester,
      account: ids.account,
      action,
      input,
      base,
      at: w.clock.now(),
      offered
    }
    const answer = await host.workspace.keep({account: ids.account, self: 'mac', command})
    assert.equal(answer.ok, true, answer.code)
    return answer
  }
  const row = id => w.view.row('schedules', id)
  const activate = id => keep('workflows.activate', {schedule: id, on: true}, row(id).revision)
  // An active schedule whose first slot is `first` after now.
  async function schedule({first = hour, cadence = 'interval', minutes = 60, on = true, ...more} = {}) {
    const timing = {cadence, firstAt: iso(w.clock.now() + first), timeZone: 'UTC', minutes}
    const {id} = await keep('schedules.change', {op: 'create', name: 'Plants', timing, template, ...more})
    if (on) await activate(id)
    return id
  }
  const put = (...changes) => w.parts.journal.transact(() => ({changes}), {lane: 'owner', flush: true})
  const setting = (name, value) =>
    w.parts.journal.transact(
      () => ({
        entries: [
          {
            type: 'setting',
            name,
            value,
            epoch: 1,
            workspace: ids.workspace,
            account: ids.account,
            run: null,
            step: null,
            operation: null,
            requester: {...w.view.row('schedules', w.view.rows('schedules')[0].id).body.requester}
          }
        ]
      }),
      {lane: 'owner', flush: true}
    )
  const draftedBy = id =>
    put({
      table: 'schedules',
      id,
      value: {...row(id), draftedBy: {kind: 'connection', id: 'conn_agent', label: 'none'}}
    })
  const connection = (op, more = {}) =>
    w.done(w.engine.change({requester: w.owner.requester, change: {op, id: 'conn_agent', by: 'owner', ...more}}))
  const marks = id => JSON.parse(w.view.text('timing_' + id).text)
  const history = id => marks(id).history.map(entry => [entry.what, entry.code, entry.slot])
  const runs = id => w.view.runsAbout('schedule', id)
  // Time passes, and what it woke runs to its next wait.
  const advance = async ms => {
    await w.clock.advance(ms)
    await w.settle()
  }
  const direct = (name, input) =>
    w.parts.contract[name]({
      channel: w.owner.channel,
      requester: w.owner.requester,
      input,
      signal: new AbortController().signal
    })
  // A new engine over the same store, and the host of it.
  async function restart(crash = false) {
    host.drain()
    await w.restart({crash})
    host = hostOf(w)
    return host
  }
  return {
    w,
    offered,
    keeper,
    keep,
    row,
    activate,
    schedule,
    put,
    setting,
    draftedBy,
    connection,
    marks,
    history,
    runs,
    direct,
    advance,
    restart,
    get host() {
      return host
    }
  }
}

test('the process ends before the start, after it and before the mark: one run each time, and the history says ran with its operation, also where the row was edited or held in between', async t => {
  // Before the start: the mark of what is pending stands, and nothing was started.
  const before = await keeperWorld(t)
  const first = await before.schedule()
  before.host.contract.start = () => Promise.reject(new Error('the process ended'))
  const gone = before.keeper()
  await before.advance(hour + 1000)
  assert.equal(before.marks(first).pending.slot, before.row(first).body.timing.firstAt)
  assert.equal(before.runs(first).length, 0)
  gone.close()
  await before.restart(true)
  before.keeper()
  await before.advance(1000)
  assert.equal(before.runs(first).length, 1)
  assert.equal(before.marks(first).pending, null)
  assert.equal(before.marks(first).history[0].what, 'ran')

  // After the start and before the mark. The row may be edited or held before the next look: the slot ran all the same.
  const feed = {...template, input: {...template.input, text: 'Feed the cat'}}
  const between = {
    'left as it was': () => {},
    edited: (k, id) => k.keep('schedules.change', {schedule: id, op: 'edit', template: feed}, k.row(id).revision),
    held: (k, id) =>
      k.keep('schedules.change', {schedule: id, op: 'hold', reason: 'connection_paused'}, k.row(id).revision)
  }
  for (const [what, change] of Object.entries(between)) {
    const after = await keeperWorld(t)
    const second = await after.schedule()
    const {start} = after.host.contract
    const {marks} = after.host.workspace
    let started = null
    after.host.contract.start = async call => {
      started = await start(call)
      after.host.workspace.marks = () => Promise.reject(new Error('the process ended'))
      return started
    }
    const lost = after.keeper()
    await after.advance(hour + 1000)
    assert.ok(started.ids.operation, what)
    assert.notEqual(after.marks(second).pending, null, what)
    lost.close()
    after.host.workspace.marks = marks
    await change(after, second)
    await after.restart()
    after.keeper()
    await after.advance(1000)
    assert.equal(after.runs(second).length, 1, what)
    const [line] = after.marks(second).history
    assert.deepEqual([line.what, line.operation], ['ran', started.ids.operation], what)
    assert.equal(after.marks(second).history.length, 1, what)
    assert.equal(after.marks(second).pending, null, what)
  }
})

test('a move to a second host with the slot due on both: the old one starts none, the new one gives the first operation again or starts the one', async t => {
  // The old host started it and was moved before it wrote the mark.
  const k = await keeperWorld(t)
  const id = await k.schedule()
  const old = k.host
  const {start} = old.contract
  let started = null
  old.contract.start = async call => {
    started = await start(call)
    old.workspace.marks = () => Promise.reject(new Error('coordinator_offline'))
    return started
  }
  k.keeper()
  await k.advance(hour + 1000)
  await k.restart()
  k.keeper()
  await k.advance(5000)
  assert.equal(k.runs(id).length, 1)
  assert.equal(k.marks(id).history[0].operation, started.ids.operation)

  // The old host was moved before the slot: it starts none, and the new one starts the one.
  const m = await keeperWorld(t)
  const other = await m.schedule()
  const left = m.host
  let asked = 0
  left.contract.start = () => {
    asked++
    return Promise.resolve(refusal('coordinator_offline'))
  }
  m.keeper()
  await m.restart()
  m.keeper()
  await m.advance(hour + 5000)
  assert.equal(asked, 0)
  assert.equal(m.runs(other).length, 1)
  assert.deepEqual(
    m.history(other).map(([what]) => what),
    ['ran']
  )
})

test('drain: no slot starts after it. A drain between the mark and the start, then resume or a move: one run and no slot refused', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule()
  k.keeper()
  k.host.drain()
  await k.advance(hour + 5000)
  assert.equal(k.runs(id).length, 0)
  assert.equal(k.w.view.text('timing_' + id) && k.marks(id).pending, null)

  for (const way of ['resume', 'move']) {
    const d = await keeperWorld(t)
    const one = await d.schedule()
    const host = d.host
    const {marks} = host.workspace
    host.workspace.marks = async given => {
      await marks(given)
      host.workspace.marks = marks
      host.drain()
    }
    d.keeper()
    await d.advance(hour + 1000)
    assert.notEqual(d.marks(one).pending, null, way)
    assert.equal(d.runs(one).length, 0, way)
    if (way === 'resume') host.resume()
    else {
      await d.restart()
      d.keeper()
    }
    await d.advance(5000)
    assert.equal(d.runs(one).length, 1, way)
    assert.deepEqual(
      d.history(one).map(([what]) => what),
      ['ran'],
      way
    )
  }
})

test('a run still waits on its card when the next slot comes: skipped with its reason, and no second run', async t => {
  const k = await keeperWorld(t, carded)
  const id = await k.schedule()
  k.keeper()
  await k.advance(hour + 1000)
  assert.equal(k.w.view.run(k.runs(id)[0]).state, 'waiting')
  await k.advance(hour)
  assert.equal(k.runs(id).length, 1)
  const {firstAt} = k.row(id).body.timing
  assert.deepEqual(k.history(id), [
    ['skipped', 'limit_reached', iso(parse(firstAt) + hour)],
    ['ran', null, firstAt]
  ])
})

test('nobody answers for 24 hours: blocked with expired, and the slot after that runs', async t => {
  const k = await keeperWorld(t, carded)
  const id = await k.schedule({first: 10 * hour, minutes: 600})
  k.keeper({tick: minute})
  await k.advance(10 * hour + minute)
  const [first] = k.runs(id)
  assert.equal(k.w.view.run(first).state, 'waiting')
  await k.advance(30 * hour)
  const run = k.w.view.run(first)
  assert.deepEqual([run.state, run.reason], ['blocked', 'expired'])
  assert.equal(k.runs(id).length, 2)
  assert.deepEqual(
    k.history(id).map(([what]) => what),
    ['ran', 'skipped', 'skipped', 'ran']
  )
})

test('five missed slots start one run, and the page can say four were missed', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule()
  await k.advance(5 * hour + 30 * minute)
  k.keeper()
  await k.advance(1000)
  assert.equal(k.runs(id).length, 1)
  const first = parse(k.row(id).body.timing.firstAt)
  assert.deepEqual(k.history(id), [
    ['ran', null, iso(first + 4 * hour)],
    ...[3, 2, 1, 0].map(n => ['missed', null, iso(first + n * hour)])
  ])
})

test('no free place: tried again, the oldest first. A Run now that comes in between: skipped, and not tried again', async t => {
  // The gate with a count of free places for the starts of schedules: the limits of the small world bound no such run.
  let places = 0
  const asked = []
  const gate = real =>
    Object.create(real, {
      check: {
        value(view, call) {
          if (call.entry !== 'start' || call.point !== 'admit' || call.channel?.via !== 'schedule')
            return real.check(view, call)
          asked.push(call.requester.id)
          return places-- > 0 ? real.check(view, call) : {ok: false, code: 'limit_reached', at: null, entries: []}
        }
      }
    })
  const k = await keeperWorld(t, {parts: {gate}, lines: [{text: 'Watered.'}, {hold: true}, ...lines()]})
  const once = first => k.schedule({first, cadence: 'once', minutes: null})
  // The newer slot stands first in the rows.
  const d = await once(hour + 10 * minute)
  const c = await once(hour)
  k.keeper()
  await k.advance(hour + 11 * minute)
  assert.deepEqual([k.runs(c).length, k.runs(d).length], [0, 0])
  assert.deepEqual([k.marks(c).history, k.marks(d).history], [[], []])
  assert.notEqual(k.marks(c).pending, null)
  assert.notEqual(k.marks(d).pending, null)
  assert.deepEqual(asked.slice(-2), [c, d])

  places = 1
  await k.advance(1000)
  assert.deepEqual([k.runs(c).length, k.runs(d).length], [1, 0])
  assert.notEqual(k.marks(d).pending, null)

  const now = await k.direct('start', {...template, key: 'n'.repeat(22), about: {kind: 'schedule', id: d}, wait: 0})
  assert.ok(now.ids.operation, now.problem)
  places = 1
  const before = asked.length
  await k.advance(1000)
  assert.deepEqual(
    k.history(d).map(([what, code]) => [what, code]),
    [['skipped', 'limit_reached']]
  )
  assert.equal(k.marks(d).pending, null)
  await k.direct('stop', {operation: now.ids.operation})
  await k.advance(hour)
  assert.equal(k.runs(d).length, 1)
  assert.equal(k.marks(d).history.length, 1)
  assert.equal(asked.length, before)
})

test('an edit while a run goes on: the run ends on what it was started with', async t => {
  const k = await keeperWorld(t, {lines: [{hold: true, text: 'Watered.'}, ...lines()]})
  const id = await k.schedule()
  k.keeper()
  await k.advance(hour + 1000)
  const [run] = k.runs(id)
  assert.equal(k.w.view.run(run).state, 'running')
  const edited = {...template, input: {...template.input, text: 'Feed the cat'}}
  await k.keep('schedules.change', {schedule: id, op: 'edit', template: edited}, k.row(id).revision)
  k.w.models.release()
  await k.w.settle()
  assert.equal(k.w.view.run(run).state, 'done')
  const said = JSON.stringify(k.w.models.calls.map(call => call.parts))
  assert.ok(said.includes(words))
  assert.ok(!said.includes('Feed the cat'))
})

test('the connection that drafted it ends: the next slot does not start and the reason stands in the row', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule()
  await k.draftedBy(id)
  k.keeper()
  await k.advance(hour + 1000)
  assert.equal(k.runs(id).length, 1)
  await k.connection('end')
  await k.advance(hour)
  assert.equal(k.runs(id).length, 1)
  assert.deepEqual([k.row(id).body.status, k.row(id).body.reason], ['paused', 'connection_ended'])
})

test('a tool added, a consent added and the default provider changed each start nothing until the owner activates again', async t => {
  const changes = {
    tool: async (k, id) => {
      const row = k.row(id)
      const grant = {...row.body.consent.grant, offered: row.body.consent.grant.offered.slice(1)}
      await k.put({
        table: 'schedules',
        id,
        value: {...row, body: {...row.body, consent: {...row.body.consent, grant}}}
      })
    },
    consent: k =>
      k.put(
        textRow(
          'text_choices',
          JSON.stringify({machine: ids.coordinator, settings: {['providers.consent.' + ids.desk + '.claude']: true}})
        )
      ),
    provider: k =>
      k.setting('route.feature.automations.schedule', {
        machine: ids.coordinator,
        provider: 'model',
        model: null,
        effort: null,
        mode: null
      })
  }
  for (const [what, change] of Object.entries(changes)) {
    const k = await keeperWorld(t)
    const id = await k.schedule()
    k.keeper()
    await k.advance(1000)
    assert.equal(k.row(id).body.status, 'active', what)
    await change(k, id)
    await k.advance(hour + 1000)
    assert.equal(k.runs(id).length, 0, what)
    assert.deepEqual([k.row(id).body.status, k.row(id).body.reason], ['paused', 'consent'], what)
    await k.activate(id)
    await k.advance(hour)
    assert.equal(k.marks(id).history.length, 1, what)
    assert.equal(k.row(id).body.status, 'active', what)
  }
})

test('back up, let one slot run, restore, open the doors: no start before the review, and after it only slots later than the review', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule()
  k.keeper()
  await k.advance(1000)
  // The backup: the row and its marks as they stand now.
  const backup = [
    {table: 'schedules', id, value: k.row(id)},
    {table: 'texts', id: 'timing_' + id, value: k.w.view.text('timing_' + id)}
  ]
  const backupAt = k.w.clock.now()
  await k.advance(hour)
  assert.equal(k.runs(id).length, 1)
  // The restore: the doors are shut, the rows are those of the backup, and the workspace is on a new line.
  k.host.drain()
  await k.put(...backup)
  await k.setting('restored', {backupAt, epoch: 1, line: 'restore_1', ancestry: []})
  k.host.resume()
  await k.advance(hour + minute)
  assert.equal(k.runs(id).length, 1)
  assert.deepEqual([k.row(id).body.status, k.row(id).body.reason], ['paused', 'restored'])

  await k.keep('schedules.change', {schedule: id, op: 'review', hold: 'restored'}, k.row(id).revision)
  assert.equal(k.row(id).body.status, 'active')
  const reviewed = k.w.clock.now()
  await k.advance(minute)
  assert.equal(k.runs(id).length, 1)
  await k.advance(hour)
  assert.equal(k.runs(id).length, 2)
  const [[what, , slot]] = k.history(id)
  assert.equal(what, 'ran')
  assert.ok(parse(slot) > reviewed)
})

test('a pause and a resume of the connection between two ticks: nothing starts before a review', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule()
  await k.draftedBy(id)
  k.keeper()
  await k.advance(1500)
  assert.equal((await k.connection('pause')).ok, true)
  assert.equal((await k.connection('resume', {confirmed: {owner: true}})).ok, true)
  await k.advance(hour)
  assert.equal(k.runs(id).length, 0)
  assert.deepEqual([k.row(id).body.status, k.row(id).body.reason], ['paused', 'connection_paused'])
  await k.keep('schedules.change', {schedule: id, op: 'review', hold: 'connection_paused'}, k.row(id).revision)
  await k.advance(hour)
  assert.equal(k.runs(id).length, 1)
})

test('a classic slot while open says yes: skipped with its reason, and launch is not called', async t => {
  const k = await keeperWorld(t)
  const timing = {cadence: 'interval', firstAt: iso(k.w.clock.now() + hour), timeZone: 'UTC', minutes: 60}
  const classic = {action: 'classic', today: {brief: 'Old'}}
  const input = {schedule: 's-1', op: 'classic', name: 'Old one', timing, template: classic, status: 'active'}
  await k.keep('schedules.change', input)
  const launched = []
  let open = true
  const today = {
    open: id => (assert.equal(id, 's-1'), open),
    launch: async asked => {
      launched.push(asked)
      return {operation: 'job_1'}
    }
  }
  k.keeper({today: () => today})
  await k.advance(hour + 1000)
  assert.deepEqual(k.history('s-1'), [['skipped', 'limit_reached', timing.firstAt]])
  assert.deepEqual(launched, [])

  open = false
  await k.advance(hour)
  assert.equal(launched.length, 1)
  assert.deepEqual([launched[0].schedule, launched[0].template], ['s-1', classic])
  assert.ok(launched[0].occurrence.startsWith('occ_'))
  const [line] = k.marks('s-1').history
  assert.deepEqual([line.what, line.operation, line.occurrence], ['ran', 'job_1', launched[0].occurrence])
})

test('a weekly schedule that ran on Monday, is changed to daily and is activated on Friday at noon: the slot of Friday 09:00 does not run, nothing is missed, and Saturday 09:00 runs', async t => {
  const k = await keeperWorld(t, {at: monday})
  const id = await k.schedule({first: 9 * hour, cadence: 'weekly', minutes: null})
  k.keeper({tick: minute})
  await k.advance(10 * hour)
  assert.equal(k.runs(id).length, 1)
  // Friday, 11:59. The first time is not touched, so the slot of Friday 09:00 is one of the new timing.
  await k.advance(4 * 24 * hour + 2 * hour - minute)
  const row = k.row(id)
  const daily = {...row.body.timing, cadence: 'daily'}
  await k.put({
    table: 'schedules',
    id,
    value: {...row, revision: row.revision + 1, body: {...row.body, timing: daily, status: 'paused', consent: null}}
  })
  await k.advance(minute)
  await k.activate(id)
  assert.equal(k.marks(id).from, iso(monday + 4 * 24 * hour + 12 * hour))
  await k.advance(20 * hour)
  assert.equal(k.runs(id).length, 1)
  await k.advance(2 * hour)
  assert.equal(k.runs(id).length, 2)
  assert.deepEqual(k.history(id), [
    ['ran', null, iso(monday + 5 * 24 * hour + 9 * hour)],
    ['ran', null, iso(monday + 9 * hour)]
  ])
})

test('a once schedule with missed skip whose slot is over 60 s late gets status done and the slot in the history as missed, and is not looked at again', async t => {
  const k = await keeperWorld(t)
  const id = await k.schedule({cadence: 'once', minutes: null, missed: 'skip'})
  await k.advance(hour + 2 * minute)
  k.keeper()
  await k.advance(5000)
  assert.equal(k.runs(id).length, 0)
  assert.equal(k.row(id).body.status, 'done')
  assert.deepEqual(k.history(id), [['missed', null, k.row(id).body.timing.firstAt]])
  const {revision} = k.row(id)
  const text = k.w.view.text('timing_' + id).text
  await k.advance(hour)
  assert.equal(k.row(id).revision, revision)
  assert.equal(k.w.view.text('timing_' + id).text, text)
})

test('with drawn handed in, a schedule of a drawn workflow asks it with {automation:<its ID>, revision, digest}', async t => {
  const k = await keeperWorld(t)
  const workflow = k.w.view.row('automations', ids.workflow)
  await k.put({table: 'automations', id: ids.workflow, value: {...workflow, body: {...workflow.body, mode: 'drawn'}}})
  const run = {action: 'automations.run', input: {automation: ids.workflow, revision: workflow.revision, input: ''}}
  const id = await k.schedule({template: run})
  const asked = []
  k.keeper({
    drawn: (view, given) => {
      asked.push(given)
      return {ok: false, code: 'unsupported'}
    }
  })
  await k.advance(hour + 1000)
  const {automation} = k.row(id).body
  assert.equal(automation.id, ids.workflow)
  assert.deepEqual(asked, [{automation: ids.workflow, revision: automation.revision, digest: automation.digest}])
  assert.deepEqual(k.history(id), [['refused', 'unsupported', k.row(id).body.timing.firstAt]])
})
