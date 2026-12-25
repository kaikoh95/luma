// Contract 5.18, 7: the entries of workflows, goals and schedules at the door of Contract 5.1, and the keeper that
// starts and ends with the host. Over the real host of the graph world, with its scripted clock, models and machines.
import assert from 'node:assert/strict'
import test from 'node:test'
import {automationDoors, automationsAttach} from '../../hub/automations-door.js'
import {limits} from '../../hub/engine-contract.js'
import {graphWorld, hour, ids, iso, pairing} from '../support/graph-world.js'

const names = [
  'workflows.goal',
  'workflows.goals',
  'workflows.list',
  'workflows.now',
  'workflows.read',
  'workflows.recordings',
  'workflows.run',
  'workflows.schedules',
  'workflows.slots'
]
const step = (title, machine, provider) => ({title, instructions: 'Do: ' + title, machine, provider})
const report = text => ({events: [{type: 'report', text, outcome: 'reported', files: []}]})
const refusedWith = code => error => error.code === code
const key = n => 'ab000000-0000-4000-8000-' + String(n).padStart(12, '0')

test('every entry has a name, a lane and a through that openEngine accepts', async t => {
  assert.equal(Object.isFrozen(automationDoors), true)
  assert.deepEqual(Object.keys(automationDoors).sort(), names)
  for (const [name, entry] of Object.entries(automationDoors)) {
    const writes = ['workflows.goal', 'workflows.now'].includes(name)
    assert.equal(Object.isFrozen(entry), true, name)
    assert.deepEqual([entry.read, entry.through, entry.long], [!writes, writes ? 'contract' : null, false], name)
    assert.equal(typeof entry.run, 'function', name)
    if (!writes) assert.equal(entry.lane({}), null, name)
  }
  assert.equal(automationDoors['workflows.goal'].lane({goal: 'g1'}), 'goal:g1')
  assert.equal(automationDoors['workflows.now'].lane({schedule: 's1'}), 'schedule:s1')

  // openEngine takes the table beside those of notes and diagrams, and tells the relay the lane of each.
  const w = await graphWorld(t)
  assert.equal(w.opened.fault, null)
  const traits = (entry, input) => w.door.traits({entry, input})
  assert.deepEqual(traits('workflows.list', {}), {read: true, lane: null, long: false})
  assert.deepEqual(traits('workflows.goal', {goal: 'g1', op: 'start'}), {read: false, lane: 'goal:g1', long: false})
  assert.deepEqual(traits('workflows.now', {schedule: 's1', key: 'k'}), {
    read: false,
    lane: 'schedule:s1',
    long: false
  })
})

test('the app and the verified portal are served, and a phone, a member and a linked page are refused as before', async t => {
  const w = await graphWorld(t)
  const flow = await w.workflow([step('Look', 'mac', 'model')], 'Morning')
  const plants = await w.schedule()
  const tidy = await w.goal()

  for (const ask of [w.inApp, w.inPortal]) {
    const listed = await ask('workflows.list', {})
    assert.deepEqual(
      listed.items.map(item => [item.id, item.title, item.revision, item.hold, item.next]),
      [[flow, 'Morning', 1, null, null]]
    )
    assert.deepEqual([listed.items[0].author.kind, listed.items[0].draftedBy, listed.next], ['owner', null, null])
    const {row, check, runs} = await ask('workflows.read', {automation: flow})
    assert.deepEqual([row.id, row.revision, row.body.mode, runs], [flow, 1, 'drawn', []])
    assert.deepEqual([check.steps.length, check.refused], [1, null])
    const schedules = await ask('workflows.schedules', {})
    assert.deepEqual(
      schedules.items.map(item => [item.id, item.revision, item.hold, item.next, item.body.status]),
      [[plants, w.row('schedules', plants).revision, null, iso(w.clock.now() + hour), 'active']]
    )
    assert.equal(schedules.items[0].marks.from, iso(w.clock.now()))
    const goals = await ask('workflows.goals', {})
    assert.deepEqual(
      goals.items.map(item => [item.id, item.title, item.hold, item.next, item.state.status]),
      [[tidy, 'Tidy the notes', null, null, 'planned']]
    )
  }

  // The door makes a channel for the app and for the owner's verified web workspace, and for nobody else.
  const body = {entry: 'workflows.list', input: {}}
  for (const surface of ['device', 'linked'])
    await assert.rejects(w.door.handle({surface, peer: {id: pairing}, body}), refusedWith('invalid_input'))
  await assert.rejects(w.door.handle({surface: 'portal', peer: null, body}), refusedWith('invalid_input'))
  // And an entry that is asked by another one all the same refuses by itself.
  const {requester, channel} = w.owner
  const asked = who => ({view: w.view, host: w.host, products: w.products, channel, requester: who, input: {}})
  const phone = {...requester, kind: 'device'}
  const member = {...requester, account: {...requester.account, standing: 'member'}}
  // A member reads the own goals and schedules (Contract 6.5).
  for (const name of names)
    for (const who of [phone, member])
      if (who !== member || !['workflows.goals', 'workflows.schedules'].includes(name))
        await assert.rejects(automationDoors[name].run(asked(who)), refusedWith('not_owner'), name)
})

test('workflows.run gives each step’s result whole or says where the rest is, and one that the caller may not read is left out with its reason', async t => {
  const w = await graphWorld(t)
  const flow = await w.workflow([step('Research', ids.desk, 'claude'), step('Build', ids.laptop, 'codex')], 'Ship')
  const long = 'Built. '.repeat(5000)
  assert.ok(Buffer.byteLength(long) > limits.reportBytes)
  w.machines.script(report('The research is done.'), report(long))
  const started = await w.start('automations.run', {automation: flow, revision: 1, input: []})
  assert.equal(started.problem, null)
  const {operation} = started.ids
  await w.advance(1000)
  assert.equal(w.view.runByOperation(operation).state, 'reported')

  const {steps} = await w.inPortal('workflows.run', {operation})
  assert.deepEqual(
    steps.map(one => [one.index, one.title, one.machine, one.provider, one.state]),
    [
      [0, 'Research', ids.desk, 'claude', 'reported'],
      [1, 'Build', ids.laptop, 'codex', 'reported']
    ]
  )
  assert.ok(steps.every(one => typeof one.operation === 'string' && Array.isArray(one.items)))
  const [first, second] = steps.map(one => one.reply)
  assert.deepEqual([first.text, first.length, first.rest], ['The research is done.', 21, null])
  assert.equal(first.author.kind, 'provider')
  // Over the bound of a report: the beginning, and where the rest is read.
  assert.equal(second.length, long.length)
  assert.equal(long.startsWith(second.text) && second.text.length < long.length, true)
  const run = w.view.runByOperation(operation)
  assert.deepEqual(second.rest, {chat: run.chat, text: w.view.steps(run.id)[1].receipt.evidence.ref, from: 8000})

  const {runs} = await w.inApp('workflows.read', {automation: flow, revision: null})
  assert.deepEqual(
    runs.map(one => [one.operation, one.state, one.revision]),
    [[operation, 'reported', 1]]
  )

  // A run whose content may be read on another machine alone: nothing of a result is told, and the reason is.
  const kept = {...w.view, run: id => ({...w.view.run(id), restrictedTo: [ids.desk]})}
  const {requester, channel} = w.owner
  const held = await automationDoors['workflows.run'].run({
    view: kept,
    host: w.host,
    products: w.products,
    channel,
    requester,
    input: {operation}
  })
  assert.deepEqual(
    held.steps.map(one => [one.state, one.reply]),
    [
      ['reported', {left: 'restricted'}],
      ['reported', {left: 'restricted'}]
    ]
  )
  await assert.rejects(w.inApp('workflows.run', {operation: 'op_none'}), refusedWith('not_found'))
})

test('Run now moves no mark, and is refused while a run about the schedule is open or the schedule is held. The same key again gives the first run', async t => {
  // The model holds its answer, so the run stays open.
  const w = await graphWorld(t, {lines: [{hold: true}, {hold: true}]})
  const plants = await w.schedule()
  const before = w.marks(plants)
  const first = await w.inApp('workflows.now', {schedule: plants, key: key(1)})
  assert.equal(first.problem, null)
  const run = w.view.runByOperation(first.ids.operation)
  assert.deepEqual([run.about, run.state], [{kind: 'schedule', id: plants}, 'running'])
  assert.deepEqual(w.marks(plants), before)

  const again = await w.inApp('workflows.now', {schedule: plants, key: key(1)})
  assert.equal(again.ids.operation, first.ids.operation)
  const beside = await w.inPortal('workflows.now', {schedule: plants, key: key(2)})
  assert.deepEqual([beside.problem, beside.ids.operation], ['limit_reached', null])
  assert.deepEqual(w.view.runsAbout('schedule', plants), [run.id])
  assert.deepEqual(w.marks(plants), before)

  // One that the owner never activated has no consent, which is a hold.
  const held = await w.schedule({on: false})
  const refused = await w.inApp('workflows.now', {schedule: held, key: key(3)})
  assert.equal(refused.error, true)
  assert.deepEqual(w.view.runsAbout('schedule', held), [])
  assert.equal((await w.inApp('workflows.now', {schedule: 'none', key: key(4)})).problem, 'not_found')

  // A classic one is run from its page of today.
  const template = {action: 'classic', today: {brief: 'Old'}}
  const timing = {cadence: 'interval', firstAt: iso(w.clock.now() + hour), timeZone: 'UTC', minutes: 60}
  const input = {schedule: 's-classic', op: 'classic', name: 'Old one', timing, template, status: 'active'}
  await w.keep('schedules.change', input)
  assert.equal((await w.inApp('workflows.now', {schedule: 's-classic', key: key(5)})).problem, 'unsupported')
})

test('a rejected attach is a fault, and close ends the keeper before the host', async t => {
  // Without today's hub there is nothing to read the ADAPTER from.
  const none = await graphWorld(t, {attach: ({host}) => automationsAttach({host, made: {}})})
  assert.deepEqual([none.opened.fault, none.opened.host], ['invalid_input', null])

  const order = []
  const w = await graphWorld(t, {
    attach: ({host, made, clock, channelOf}) => {
      const app = channelOf({via: 'app', handle: null})
      const every = (ms, fn) => {
        const stop = clock.every(ms, fn)
        return () => {
          // The host still answers when the keeper's clock is stopped.
          order.push(['keeper', host.stamp(app).ok])
          stop()
        }
      }
      return automationsAttach({host, made, clock: {...clock, every}})
    }
  })
  await w.close()
  order.push(['host', w.host.stamp(w.owner.channel).ok])
  assert.deepEqual(order, [
    ['keeper', true],
    ['host', false]
  ])
})

test('the clock that is handed in drives the keeper, and an ADAPTER that is set after attach is used at the next tick', async t => {
  const w = await graphWorld(t)
  const plants = await w.schedule()
  const template = {action: 'classic', today: {brief: 'Old'}}
  const timing = {cadence: 'interval', firstAt: iso(w.clock.now() + hour), timeZone: 'UTC', minutes: 60}
  const input = {schedule: 's-classic', op: 'classic', name: 'Old one', timing, template, status: 'active'}
  await w.keep('schedules.change', input)

  // Nothing starts while the clock of the world stands, however long the test waits.
  await w.settle()
  assert.deepEqual(w.view.runsAbout('schedule', plants), [])
  await w.advance(hour + 1000)
  assert.equal(w.view.runsAbout('schedule', plants).length, 1)
  assert.deepEqual(
    w.marks(plants).history.map(line => [line.what, line.slot]),
    [['ran', timing.firstAt]]
  )
  // No ADAPTER yet: the classic slot waits.
  assert.equal(w.marks('s-classic').history.length, 0)

  const launched = []
  w.hub.adapters = {
    workflows: {
      open: (hub, id) => (launched.push(['open', hub === w.hub, id]), false),
      launch: async (hub, job) => (launched.push(['launch', hub === w.hub, job.schedule]), {operation: 'job_1'})
    }
  }
  await w.advance(1000)
  assert.deepEqual(launched, [
    ['open', true, 's-classic'],
    ['launch', true, 's-classic']
  ])
  assert.deepEqual(
    w.marks('s-classic').history.map(line => [line.what, line.operation]),
    [['ran', 'job_1']]
  )
})

test('workflows.slots gives the next slots, and names the one that a change of the clock moves', async () => {
  const {requester, channel} = {
    requester: {kind: 'web', account: {id: 'a', standing: 'owner'}},
    channel: {via: 'portal'}
  }
  const slotsOf = input => automationDoors['workflows.slots'].run({requester, channel, input})
  const daily = firstAt => ({cadence: 'daily', firstAt, timeZone: 'Europe/Berlin', minutes: null})
  // 02:30 is left out on 28 March 2027 and comes twice on 31 October.
  assert.deepEqual(
    await slotsOf({timing: daily('2027-03-27T01:30:00.000Z'), count: 3, after: '2027-03-26T00:00:00Z'}),
    {
      slots: ['2027-03-27T01:30:00.000Z', '2027-03-28T01:30:00.000Z', '2027-03-29T00:30:00.000Z'],
      notes: [{slot: '2027-03-28T01:30:00.000Z', change: 'forward', wall: '03:30'}]
    }
  )
  assert.deepEqual(
    await slotsOf({timing: daily('2027-10-30T00:30:00.000Z'), count: 3, after: '2027-10-29T00:00:00Z'}),
    {
      slots: ['2027-10-30T00:30:00.000Z', '2027-10-31T00:30:00.000Z', '2027-11-01T01:30:00.000Z'],
      notes: [{slot: '2027-10-31T00:30:00.000Z', change: 'back', wall: '02:30'}]
    }
  )
  await assert.rejects(
    slotsOf({timing: {...daily('2027-03-27T01:30:00.000Z'), timeZone: 'Nowhere/None'}}),
    refusedWith('invalid_input')
  )
  await assert.rejects(slotsOf({timing: daily('2027-03-27T01:30:00.000Z'), count: 51}), refusedWith('invalid_input'))
})

test('workflows.schedules and workflows.goals give restored with the date of the backup after a restore, and null before one', async t => {
  const w = await graphWorld(t)
  const plants = await w.schedule()
  const tidy = await w.goal()
  for (const entry of ['workflows.schedules', 'workflows.goals'])
    assert.equal((await w.inApp(entry, {})).restored, null, entry)

  const backupAt = iso(w.clock.now() - hour)
  await w.host.parts.journal.transact(
    () => ({
      entries: [
        {
          type: 'setting',
          name: 'restored',
          value: {backupAt, epoch: 1, line: 'restore_1', ancestry: []},
          epoch: w.host.epoch(),
          workspace: ids.workspace,
          account: ids.account,
          run: null,
          step: null,
          operation: null,
          requester: {...w.row('schedules', plants).body.requester}
        }
      ]
    }),
    {lane: 'owner', flush: true}
  )
  const schedules = await w.inApp('workflows.schedules', {})
  assert.deepEqual(schedules.restored, {backupAt})
  assert.deepEqual([schedules.items[0].id, schedules.items[0].hold], [plants, 'restored'])
  const goals = await w.inPortal('workflows.goals', {})
  assert.deepEqual(goals.restored, {backupAt})
  assert.deepEqual([goals.items[0].id, goals.items[0].hold], [tidy, 'restored'])
})
