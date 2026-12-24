import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRegistry, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {consentSha, grantOf} from '../../hub/automation-holds.js'
import {actor, asks, limits} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {turnReaders} from '../../hub/engine-isolation.js'
import {channel, fullGrant, gateWorld, machine, other, pressSwitches, route} from '../support/gate.js'
import {launch, receipt} from '../support/journal-entries.js'

const DAY = 86_400_000
const HOSTED = 'conn_hosted'

const refused = (answer, code, check, at) => {
  assert.equal(answer.ok, false, 'refused with ' + code + ', got ' + JSON.stringify(answer))
  assert.equal(answer.code, code)
  if (check !== undefined) assert.equal(answer.check, check)
  if (at !== undefined) assert.equal(answer.at, at)
}
const passed = answer => assert.equal(answer.ok, true, 'passed, got ' + answer.code + ' at ' + answer.check)

const task = (over = {}) => ({
  action: 'tasks.run',
  input: {machine, provider: 'synthetic', goal: 'Do the thing.'},
  ask: asks.dispatch,
  ...over
})
// A task that names one note, so that the data rule has something to judge.
const referred = (revision = 1, over = {}) =>
  task({
    input: {
      machine,
      provider: 'synthetic',
      goal: 'Do the thing.',
      references: [{kind: 'note', id: 'note_1', revision}]
    },
    ...over
  })

// The grant of one scope, changed; a null edit takes the scope out.
const grantWith = (scope, edit, registry) =>
  fullGrant(registry).flatMap(grant => (grant.scope !== scope ? [grant] : edit ? [{...grant, ...edit(grant)}] : []))

// A tool call of a provider inside a seeded run of this requester.
async function inRun(w, requester, options = {}) {
  const seeded = await w.seedRun({requester, ...options})
  await w.seedLaunch(seeded)
  return seeded
}

const paired = w => w.connection({id: 'conn_paired', door: 'paired', device: other, label: 'mine'})
const hosted = w => w.connection({id: HOSTED, door: 'hosted', label: 'cloud'})
// A CALL of a connection at the paired or the hosted door.
const atDoor = (w, via, over = {}, given = {}) => {
  const requester = w.requester(via, via === 'paired' ? {machine: other} : {handle: HOSTED})
  const call = w.call({requester, ...over})
  return {...call, channel: channel(via, via === 'paired' ? {machine: other, ...given} : {handle: HOSTED, ...given})}
}

// A copy of the registry with one row changed.
const registryWith = (id, edit) => createRegistry(toolRows.map(row => (row.id === id ? {...row, ...edit(row)} : row)))

// ---------------------------------------------------------------- the order and the doors
test('a call that fails every check is refused by the first one, and by the next each time one cause is mended', async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.agent, {input: {text: 'Please.', answer_only: true}})
  await w.put('note', 'note_1', {withheld: true})
  const call = w.bridgeCall(seeded, referred(2))
  const input = call.input
  const admit = w.limits.admit
  w.limits.admit = () => ({ok: false, code: 'limit_reached'})
  await w.set('connections', false)
  await w.hold('pause', 'owner')
  w.epoch = 8
  await w.patch({scopes: grantWith('tasks:run', null)})
  input.machine = 'a11ce000-0000-4000-8000-000000000099'
  input.extra = 1
  input.goal = 'a\u202eb'
  call.key = ''
  const fits = w.limits.fits
  w.limits.fits = () => ({ok: false, code: 'budget_reached'})
  w.routes = []

  const next = async (code, check, mend) => {
    refused(await w.check(call), code, check)
    await mend()
  }
  await next('limit_reached', '0', () => (w.limits.admit = admit))
  await next('not_connected', '1', () => w.set('connections', true))
  await next('paused', '2', () => w.patch({holds: []}))
  await next('coordinator_offline', '3', () => (w.epoch = 7))
  await next('scope_needed', '4', () => w.patch({scopes: grantWith('tasks:run', () => ({targets: [machine]}))}))
  await next('not_found', '4', () => (input.machine = other))
  await next('target_not_granted', '4', () => (input.machine = machine))
  await next('unsupported', '4', async () => {
    const free = w.bridgeCall(await inRun(w, w.agent))
    Object.assign(call, {requester: free.requester, run: free.run, origin: free.origin})
  })
  await next('invalid_input', '4', () => delete input.extra)
  await next('text_not_displayable', '4', () => (input.goal = 'Do the thing.'))
  await next('not_found', '5', () => w.put('note', 'note_1'))
  await next('key_required', '5', () => (call.key = 'k'.repeat(22)))
  await next('stale_revision', '5', () => (input.references[0].revision = 1))
  await next('budget_reached', '6', () => (w.limits.fits = fits))
  await next('unsupported', '7', () => (w.routes = [route()]))
  passed(await w.check(call))
})

test('the app, the portal and a connection get the same refusal for one bad input, item, key and revision', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const causes = [
    ['invalid_input', call => (call.input.extra = 1)],
    ['not_found', call => (call.input.references[0].id = 'note_none')],
    ['key_required', call => (call.key = '')],
    ['stale_revision', call => (call.input.references[0].revision = 2)]
  ]
  for (const [code, spoil] of causes) {
    const answers = []
    for (const requester of [w.owner, w.portal, w.agent]) {
      const call = w.call({requester, ...referred()})
      spoil(call)
      const {ok, code: given, check, at} = await w.check(call)
      answers.push({ok, code: given, check, at})
    }
    assert.equal(answers[0].code, code)
    assert.deepEqual(answers[1], answers[0])
    assert.deepEqual(answers[2], answers[0])
  }
})

test('a refusal writes one activity row and reserves no operation', async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent, action: 'nothing.here'})
  const answer = await w.check(call)
  refused(answer, 'invalid_input')
  assert.equal(answer.operation, null)
  assert.deepEqual(
    answer.entries.map(entry => [entry.type, entry.kind]),
    [['activity', 'refused']]
  )
  await w.append(answer.entries, [], {requester: w.agent})
  assert.equal(w.view.activity().length, 1)
  assert.equal(w.view.operation(call.fresh), null)
})

test('an admitted change answers with its reserved operation, its reservation and its admission in one go', async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent})
  const answer = await w.check(call)
  passed(answer)
  const reserved = answer.entries.find(entry => entry.type === 'operation.reserved')
  assert.equal(reserved.operation, answer.operation)
  assert.deepEqual(reserved.admission, answer.admission)
  const held = answer.entries.find(entry => entry.type === 'limit.reserved')
  assert.equal(held.reservation, answer.reservation)
  assert.equal(held.operation, answer.operation)
})

test('an admission records the door, the connection, its grant and switches, the epoch and the wish to look first', async () => {
  const w = await gateWorld()
  const {admission} = await w.check(w.call({requester: w.agent, review: true}))
  assert.deepEqual(
    {
      via: admission.via,
      connection: admission.connection,
      grant: admission.grant,
      switches: admission.switches,
      epoch: admission.epoch,
      review: admission.review
    },
    {via: 'local', connection: 'conn_1', grant: 1, switches: pressSwitches, epoch: 7, review: true}
  )
})

test('a call over the rate of its connection is refused with limit_reached before anything else is judged', async () => {
  const w = await gateWorld()
  for (let i = 0; i < limits.callsPerMinute.local; i++) passed(await w.check(w.call({requester: w.agent})))
  await w.set('connections', false)
  refused(await w.check(w.call({requester: w.agent, action: 'nothing.here'})), 'limit_reached', '0')
})

test('a repeat of a finished call still counts against the rate of its connection', async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent})
  const first = await w.admit(call)
  for (let i = 1; i < limits.callsPerMinute.local; i++) {
    const again = await w.check(call)
    assert.equal(again.repeat, first.operation)
  }
  refused(await w.check(call), 'limit_reached', '0')
})

test("with Connections off, a call at an agent's door is refused with not_connected", async () => {
  const w = await gateWorld()
  await w.set('connections', false)
  refused(await w.check(w.call({requester: w.agent})), 'not_connected', '1')
  passed(await w.check(w.call()))
})

test('with the hosted switch off, a call at the hosted door is refused although Connections is on', async () => {
  const w = await gateWorld()
  await hosted(w)
  const call = () => atDoor(w, 'hosted', {action: 'luma.status', input: {}, ask: null})
  passed(await w.check(call()))
  await w.set('hosted', false)
  refused(await w.check(call()), 'not_connected', '1')
  passed(await w.check(w.call({requester: w.agent})))
})

// The channel of a connection at its local door, with something wrong.
const local = (w, over) => {
  const call = w.call({requester: w.agent})
  return {...call, channel: channel('local', over)}
}

test("an agent's door refuses a person who is not the owner", async () => {
  const w = await gateWorld()
  refused(await w.check(local(w, {account: {id: w.agent.account.id, standing: 'member'}})), 'not_connected', '1')
})

test("an agent's door refuses a machine that is shared with another account", async () => {
  const w = await gateWorld()
  refused(await w.check(local(w, {shares: 1})), 'not_connected', '1')
})

test("each agent's door takes its one class of device and refuses every other", async () => {
  const w = await gateWorld()
  await paired(w)
  await hosted(w)
  const status = {action: 'luma.status', input: {}, ask: null}
  const doors = [
    ['hub', ['desktop', 'worker', 'web'], deviceClass => local(w, {deviceClass})],
    ['desktop', ['hub', 'worker', 'web'], deviceClass => atDoor(w, 'paired', status, {deviceClass})],
    ['worker', ['hub', 'desktop', 'web'], deviceClass => atDoor(w, 'hosted', status, {deviceClass})]
  ]
  for (const [own, others, call] of doors) {
    passed(await w.check(call(own)))
    for (const deviceClass of others) refused(await w.check(call(deviceClass)), 'not_connected', '1')
  }
})

test('a call over a channel that Luma does not know is refused with not_connected', async () => {
  const w = await gateWorld()
  refused(await w.check({...w.call(), channel: channel('telepathy')}), 'not_connected', '1')
})

test('a labelled call from inside a Luma run is refused with inside_a_run', async () => {
  const w = await gateWorld()
  refused(await w.check(local(w, {insideRun: true})), 'inside_a_run', '1')
})

test('a labelled caller whose process cannot be placed counts as inside a run', async () => {
  const w = await gateWorld()
  refused(await w.check(local(w, {insideRun: null})), 'inside_a_run', '1')
})

test('a call from inside a run that carries no label is refused with not_connected', async () => {
  const w = await gateWorld()
  refused(await w.check(local(w, {insideRun: true, label: null})), 'not_connected', '1')
})

test("a tool call from the owner's own run works with Connections off", async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.owner)
  await w.set('connections', false)
  passed(await w.check(w.bridgeCall(seeded)))
})

test("a tool call from a connection's run is refused once Connections is off", async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.agent)
  passed(await w.check(w.bridgeCall(seeded)))
  await w.set('connections', false)
  refused(await w.check(w.bridgeCall(seeded)), 'not_connected', '1')
})

test('a start with no channel and no run behind it is refused with not_connected', async () => {
  const w = await gateWorld()
  refused(await w.check({...w.call(), channel: null}), 'not_connected', '1')
})

test('a step of a run is judged from what was recorded when its run was admitted', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.portal})
  const answer = await w.check(w.stepCall(seeded))
  passed(answer)
  assert.equal(answer.admission.via, 'portal')
  const agents = await w.seedRun({requester: w.agent})
  await w.set('connections', false)
  refused(await w.check(w.stepCall(agents)), 'not_connected', '1')
})

test('a step of a run that the owner wanted to look at first carries that wish too', async () => {
  const w = await gateWorld()
  const wanted = await w.seedRun({review: true})
  assert.equal((await w.check(w.stepCall(wanted))).admission.review, true)
  const plain = await w.seedRun()
  assert.equal((await w.check(w.stepCall(plain))).admission.review, false)
})

test('a call whose channel gives another requester than the call names is refused', async () => {
  const w = await gateWorld()
  refused(await w.check({...w.call({requester: w.portal}), channel: channel('app')}), 'not_connected', '2')
})

test('a requester of an unknown kind is refused with not_connected and nothing is looked up', async () => {
  const w = await gateWorld()
  const looked = () => assert.fail('nothing is looked up')
  const view = new Proxy({}, {get: looked})
  w.limits.admit = looked
  w.access.stamp = looked
  w.access.rights = looked
  refused(w.gate.check(view, {...w.call(), requester: {...w.owner, kind: 'robot'}}), 'not_connected', '2')
})

test('a paused connection is refused with paused', async () => {
  const w = await gateWorld()
  await w.hold('pause', 'owner')
  refused(await w.check(w.call({requester: w.agent})), 'paused', '2')
})

test('a connection whose owner signed out is refused with signed_out', async () => {
  const w = await gateWorld()
  await w.hold('suspension', 'sign-out')
  refused(await w.check(w.call({requester: w.agent})), 'signed_out', '2')
})

test('a connection that has ended is refused with ended', async () => {
  const w = await gateWorld()
  await w.patch({base: 'ended'})
  refused(await w.check(w.call({requester: w.agent})), 'ended', '2')
})

test('a connection that came back from a backup is refused with restored', async () => {
  const w = await gateWorld()
  await w.hold('restore', 'backup')
  refused(await w.check(w.call({requester: w.agent})), 'restored', '2')
})

test('a tool call of a run that was stopped is refused with not_connected', async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.owner)
  passed(await w.check(w.bridgeCall(seeded)))
  await w.append([{type: 'stop.asked', by: actor(w.owner)}], [], {run: seeded.run, operation: seeded.operation})
  refused(await w.check(w.bridgeCall(seeded)), 'not_connected', '2')
})

const continued = (w, operation, requester = w.agent) =>
  w.call({requester, entry: 'continue', action: null, input: {}, operation, key: null, run: null, ask: null})

test('a connection that only paused itself may continue, and every other call of it is refused', async () => {
  const w = await gateWorld()
  const mine = await w.admit(w.call({requester: w.agent}))
  await w.hold('pause', 'connection')
  passed(await w.check(continued(w, mine.operation)))
  refused(await w.check(w.call({requester: w.agent})), 'paused', '2')
  refused(await w.check({...continued(w, mine.operation), entry: 'inspect'}), 'paused', '2')
  await w.hold('pause', 'owner')
  refused(await w.check(continued(w, mine.operation)), 'paused')
})

test('a paired machine and the hosted door hear only not_connected until the request itself is read', async () => {
  const w = await gateWorld()
  await paired(w)
  await hosted(w)
  await w.hold('pause', 'owner', 'conn_paired')
  await w.hold('restore', 'backup', HOSTED)
  const status = {action: 'luma.status', input: {}, ask: null}
  refused(await w.check(atDoor(w, 'paired', status)), 'not_connected', '2')
  refused(await w.check(atDoor(w, 'hosted', status)), 'not_connected', '2')
  refused(await w.check(atDoor(w, 'paired', status, {shares: 1})), 'not_connected', '1')
  await w.patch({holds: []}, 'conn_paired')
  refused(await w.check(atDoor(w, 'paired', {action: 'nothing.here'})), 'invalid_input', '4')
})

test('a revocation that is not recorded yet already refuses the call, and the refusal records it', async () => {
  const w = await gateWorld()
  w.revocations = [{id: 'rev_1', connection: 'conn_1', to: 'paused', reason: 'owner', at: w.clock.now()}]
  const answer = await w.check(w.call({requester: w.agent}))
  refused(answer, 'paused', '3')
  await w.append(answer.entries, [], {requester: w.agent})
  assert.deepEqual(
    w.view.connection('conn_1').holds.map(hold => hold.kind),
    ['pause']
  )
  assert.ok(w.view.setting('revocation.rev_1'))
})

test('a pending suspension refuses the continue of a connection that paused itself', async () => {
  const w = await gateWorld()
  const mine = await w.admit(w.call({requester: w.agent}))
  await w.hold('pause', 'connection')
  w.revocations = [{id: 'rev_1', connection: 'conn_1', to: 'suspended', reason: 'sign-out', at: w.clock.now()}]
  refused(await w.check(continued(w, mine.operation)), 'signed_out', '3')
})

test('a step whose run began under an older coordinator is refused with coordinator_offline', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  w.epoch = 8
  refused(await w.check(w.stepCall(seeded)), 'coordinator_offline', '3')
})

test('a new request after a coordinator change is admitted under the new epoch', async () => {
  const w = await gateWorld()
  w.epoch = 8
  const answer = await w.check(w.call())
  passed(answer)
  assert.equal(answer.admission.epoch, 8)
})

// A step's task, admitted and then answered by what it started.
async function replying(w) {
  const seeded = await w.seedRun()
  const call = w.stepCall(seeded, task())
  const answer = await w.admit(call, {step: 1})
  return {seeded, arrive: () => w.check(w.later(call, answer, 'arrive', {channel: null}))}
}

test('a reply that was sent before a stop is refused when it arrives after it', async () => {
  const w = await gateWorld()
  const {seeded, arrive} = await replying(w)
  passed(await arrive())
  await w.append([{type: 'stop.asked', by: actor(w.owner)}], [], {run: seeded.run, operation: seeded.operation})
  refused(await arrive(), 'not_connected', '2')
})

test('a reply that arrives after a coordinator change is refused, however early it was sent', async () => {
  const w = await gateWorld()
  const {arrive} = await replying(w)
  passed(await arrive())
  w.epoch = 8
  refused(await arrive(), 'coordinator_offline', '3')
})

// ---------------------------------------------------------------- check 4
test('an action that does not exist is refused with invalid_input at the field action', async () => {
  const w = await gateWorld()
  refused(await w.check(w.call({action: 'nothing.here'})), 'invalid_input', '4', 'action')
})

test('an action that stays with a person is refused to a connection with needs_person', async () => {
  const w = await gateWorld()
  refused(await w.check(w.call({requester: w.agent, action: 'notes.undo', input: {}})), 'needs_person', '4')
})

test('a refusal for a person names the place to go only where the action list has one', async () => {
  const w = await gateWorld()
  const named = await w.check(w.call({requester: w.agent, action: 'devices.run.note', input: {}}))
  refused(named, 'needs_person', '4')
  assert.equal(named.say, 'noteDraft')
  const unnamed = await w.check(w.call({requester: w.agent, action: 'notes.undo', input: {}}))
  refused(unnamed, 'needs_person', '4')
  assert.equal(Object.hasOwn(unnamed, 'say'), false)
})

test('an action that agents reach only through a request in words is refused as a direct call with unsupported', async () => {
  const registry = registryWith('files.write', row => ({exposure: {...row.exposure, agent: 'through-ask'}}))
  const w = await gateWorld({registry})
  refused(await w.check(w.call({requester: w.agent})), 'unsupported', '4')
  passed(await w.check(w.stepCall(await w.seedRun({requester: w.agent}), {input: w.call({requester: w.agent}).input})))
})

test('an action that no step of a run is offered is refused there with unsupported', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  refused(await w.check(w.stepCall(seeded, {action: 'luma.status', input: {}})), 'unsupported', '4')
})

test("a step of a connection's run that asks for an action kept for the owner's own turns is refused", async () => {
  const w = await gateWorld()
  const note = {action: 'devices.run.note', input: {machine, action: 'note', text: 'Buy milk.'}}
  const owners = await w.seedRun()
  passed(await w.check(w.stepCall(owners, note)))
  const agents = await w.seedRun({requester: w.agent})
  refused(await w.check(w.stepCall(agents, note)), 'needs_person', '4')
})

test('a call under a scope that the grant lacks is refused with scope_needed', async () => {
  const w = await gateWorld()
  await w.patch({scopes: grantWith('tasks:run', null)})
  refused(await w.check(w.call({requester: w.agent, ...task()})), 'scope_needed', '4')
})

test('an action newer than the grant is refused with scope_needed although its scope is granted', async () => {
  const w = await gateWorld()
  await w.patch({scopes: grantWith('ask', grant => ({actions: grant.actions.filter(id => id !== 'files.write')}))})
  refused(await w.check(w.call({requester: w.agent})), 'scope_needed', '4')
})

test('an action that needs a second scope is refused while the grant lacks that scope', async () => {
  const w = await gateWorld()
  const inspect = {requester: w.agent, action: 'machines.inspect.providers', input: {machine}, ask: null}
  passed(await w.check(w.call(inspect)))
  await w.patch({scopes: grantWith('tasks:run', null)})
  refused(await w.check(w.call(inspect)), 'scope_needed', '4')
})

test('a machine of the owner that the grant does not name is refused with target_not_granted', async () => {
  const w = await gateWorld()
  await w.patch({scopes: grantWith('tasks:run', () => ({targets: [machine]}))})
  const call = w.call({requester: w.agent, ...task()})
  passed(await w.check(call))
  call.input.machine = other
  refused(await w.check(call), 'target_not_granted', '4')
})

test('a provider that the grant does not name on that machine is refused with target_not_granted', async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent, ...task()})
  call.input.provider = 'elsewhere'
  refused(await w.check(call), 'target_not_granted', '4')
})

test('a machine that does not exist and one of another account are both not_found', async () => {
  const w = await gateWorld()
  const theirs = 'a11ce000-0000-4000-8000-000000000098'
  w.catalogue.machine = id => (id === theirs ? {account: 'a11ce000-0000-4000-8000-0000000000ff'} : null)
  const answers = []
  for (const id of ['a11ce000-0000-4000-8000-000000000099', theirs]) {
    const call = w.call({requester: w.agent, ...task()})
    call.input.machine = id
    const {code, check, at} = await w.check(call)
    answers.push({code, check, at})
  }
  assert.deepEqual(answers[0], {code: 'not_found', check: '4', at: null})
  assert.deepEqual(answers[1], answers[0])
})

test('a workflow that changed since it was granted is outside the grant and not_found', async () => {
  const w = await gateWorld()
  const body = {steps: ['first'], diagrams: [], published: null}
  await w.put('automation', 'auto_1', {body})
  await w.patch({scopes: grantWith('automation:run', () => ({automations: [sha(body)]}))})
  const run = w.call({
    requester: w.agent,
    action: 'automations.run',
    input: {automation: 'auto_1', revision: 1},
    ask: asks.workflow
  })
  passed(await w.check(run))
  await w.put('automation', 'auto_1', {body: {...body, steps: ['changed']}})
  refused(await w.check(run), 'not_found', '4')
})

test('a grant for one note does not reach the draft of another note', async () => {
  const w = await gateWorld()
  await w.patch({scopes: grantWith('notes:write', () => ({targets: ['note_1']}))})
  const own = await w.stageDraft({requester: w.agent, note: 'note_1'})
  const away = await w.stageDraft({requester: w.agent, note: 'note_2'})
  const save = draft => w.call({requester: w.agent, action: 'notes.save', input: {draft}, ask: asks.command})
  passed(await w.check(save(own.draft)))
  refused(await w.check(save(away.draft)), 'not_found', '4')
})

test('a note outside the notes that the grant names is not_found', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  await w.put('note', 'note_2')
  await w.patch({scopes: grantWith('notes:read', () => ({targets: ['note_1']}))})
  const read = note => w.call({requester: w.agent, action: 'notes.read', input: {note}, ask: null})
  passed(await w.check(read('note_1')))
  refused(await w.check(read('note_2')), 'not_found', '4')
})

test('a request that names a Universe outside the grant is not_found', async () => {
  const w = await gateWorld()
  await w.patch({scopes: grantWith('universe:read', () => ({universes: ['universe_1']}))})
  const search = universe =>
    w.call({requester: w.agent, action: 'universe.search', input: {universe, text: 'a'}, ask: null})
  passed(await w.check(search('universe_1')))
  refused(await w.check(search('universe_2')), 'not_found', '4')
})

test('an action that a door does not carry is refused at that door with unsupported', async () => {
  const w = await gateWorld()
  await hosted(w)
  await w.put('note', 'note_1')
  refused(
    await w.check(atDoor(w, 'hosted', {action: 'notes.read', input: {note: 'note_1'}, ask: null})),
    'unsupported',
    '4'
  )
})

test('a paired connection that names the coordinator as the machine of a task is refused', async () => {
  const w = await gateWorld()
  await paired(w)
  refused(await w.check(atDoor(w, 'paired', task())), 'unsupported', '4')
  const elsewhere = atDoor(w, 'paired', task())
  elsewhere.input = {...elsewhere.input, machine: other}
  w.routes = [route({host: other})]
  passed(await w.check(elsewhere))
})

test("a product that has not moved to Luma's engine yet answers not_migrated", async () => {
  const w = await gateWorld({registry: registryWith('files.write', () => ({migrated: false}))})
  refused(await w.check(w.call()), 'not_migrated', '4')
})

test('a request that may only be answered stages, starts and commits nothing', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const seeded = await w.seedRun({input: {text: 'Just answer.', answer_only: true}})
  refused(await w.check(w.stepCall(seeded, {action: 'notes.draft.new', input: {title: 'A'}})), 'unsupported', '4')
  refused(await w.check(w.stepCall(seeded, task())), 'unsupported', '4')
  refused(await w.check(w.stepCall(seeded)), 'unsupported', '4')
  passed(await w.check(w.stepCall(seeded, {action: 'notes.read', input: {note: 'note_1'}, ask: null})))
})

test('a local-only request hands no task to a provider without a local route, and raises no card for it', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.agent, input: {text: 'Here only.', local_only: true}})
  const answer = await w.check(w.stepCall(seeded, task()))
  refused(answer, 'unsupported', '4')
  assert.equal(answer.raise, null)
})

test('a local-only request may hand a task to a provider with a local route on that machine', async () => {
  const w = await gateWorld()
  w.routes = [route({type: 'local'})]
  const seeded = await w.seedRun({input: {text: 'Here only.', local_only: true}})
  passed(await w.check(w.stepCall(seeded, task())))
})

test('a turn that read a restricted entry hands no task to a machine outside the restriction', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  await w.seedCall(seeded, {restrictedTo: [other]})
  refused(await w.check(w.stepCall(seeded, task())), 'not_found', '5')
})

test('a turn that read a restricted entry still hands a task to a machine that the restriction names', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  await w.seedCall(seeded, {restrictedTo: [machine]})
  passed(await w.check(w.stepCall(seeded, task())))
})

test('a workflow cannot be started by a tool call of a running provider', async () => {
  const w = await gateWorld()
  await w.put('automation', 'auto_1')
  const seeded = await inRun(w, w.owner)
  const run = {action: 'automations.run', input: {automation: 'auto_1', revision: 1}, ask: asks.workflow}
  passed(await w.check(w.call(run)))
  refused(await w.check(w.bridgeCall(seeded, run)), 'unsupported', '4')
})

// ---------------------------------------------------------------- size, shape and what may be read
test('a request over 16 KiB is refused, and one up to 64 KiB passes where the action allows it', async () => {
  const w = await gateWorld()
  const big = length => ({input: {chat: 'chat_1', name: 'a.txt', content: 'x'.repeat(length)}})
  passed(await w.check(w.call(big(40_000))))
  refused(await w.check(w.call(big(limits.call.large))), 'invalid_input', '4', 'input')
  const sum = {action: 'math.calculate', input: {expression: '1'.repeat(limits.call.bytes)}, ask: null}
  refused(await w.check(w.call(sum)), 'invalid_input', '4', 'input')
})

test('a field that the action does not have is refused with invalid_input and named', async () => {
  const w = await gateWorld()
  const call = w.call()
  // A field that Luma knows is named. A word of the caller's own is never echoed: it is 'input'.
  refused(
    await w.check({...call, input: {...call.input, separate_from: 'op_1'}}),
    'invalid_input',
    '4',
    'separate_from'
  )
  refused(await w.check({...call, input: {...call.input, colour: 'red'}}), 'invalid_input', '4', 'input')
})

test('an input from which no target can be read is invalid_input and never a fault of Luma', async () => {
  const w = await gateWorld()
  const read = input => w.call({action: 'web.read', input, ask: asks.address})
  refused(await w.check(read({address: 5})), 'invalid_input', '4', 'address')
  const none = await w.check(read(null))
  refused(none, 'invalid_input', '4')
})

test('free text that cannot be shown is refused with text_not_displayable, inside a list too', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const call = w.call()
  call.input.content = 'a\u202eb'
  refused(await w.check(call), 'text_not_displayable', '4', 'content')
  const changes = [{op: 'replace-text', from: 'a', to: 'b', text: 'a\u202eb'}]
  const listed = w.call({
    action: 'notes.draft.change',
    input: {note: 'note_1', base_revision: 1, changes},
    ask: asks.draft
  })
  refused(await w.check(listed), 'text_not_displayable', '4', 'changes')
})

test('an item that the data rule hides is refused as a target and as a reference', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1', {withheld: true})
  const read = w.call({requester: w.agent, action: 'notes.read', input: {note: 'note_1'}, ask: null})
  refused(await w.check(read), 'not_found', '5')
  refused(await w.check(w.call({requester: w.agent, ...referred()})), 'not_found', '5')
  await w.put('note', 'note_1')
  passed(await w.check(read))
  passed(await w.check(w.call({requester: w.agent, ...referred()})))
})

const words = (w, requester, chat, over = {}) =>
  w.call({requester, action: 'luma.ask', input: {text: 'Go on.', chat}, ask: asks.words, ...over})

test("the owner's request in words in a connection's chat is refused with unsupported", async () => {
  const w = await gateWorld()
  refused(await w.check(words(w, w.owner, 'chat_agent')), 'unsupported', '5')
  passed(await w.check(words(w, w.owner, 'chat_1')))
})

test("a paired device's request in words in a connection's chat is refused with not_found", async () => {
  const w = await gateWorld()
  refused(await w.check(words(w, w.device, 'chat_agent')), 'not_found', '5')
})

test('a connection that names a chat that is not its own gets not_found', async () => {
  const w = await gateWorld()
  refused(await w.check(words(w, w.agent, 'chat_1')), 'not_found', '5')
})

test('a connection goes on in a chat that it opened itself', async () => {
  const w = await gateWorld()
  await w.seedRun({requester: w.agent, chat: 'chat_new'})
  await w.put('chat', 'chat_new')
  passed(await w.check(words(w, w.agent, 'chat_new')))
})

test("a connection's draft is not saved by a plain save request of the owner: needs_person", async () => {
  const w = await gateWorld()
  const {draft} = await w.stageDraft({requester: w.agent})
  refused(await w.check(w.call({action: 'notes.save', input: {draft}})), 'needs_person', '5')
})

test('a save of a closed draft of another connection is refused with not_found', async () => {
  const w = await gateWorld()
  await w.connection({id: 'conn_2', label: 'second'})
  const {draft} = await w.stageDraft({requester: w.agent})
  const second = w.requester('local', {label: 'second'})
  const save = w.call({requester: second, action: 'notes.save', input: {draft}})
  save.channel = channel('local', {label: 'second'})
  await w.append([{type: 'draft.closed', draft, how: 'discarded'}])
  refused(await w.check(save), 'not_found', '5')
})

// ---------------------------------------------------------------- who reads
test('the reader of a machine task is the machine that it runs on', async () => {
  const w = await gateWorld()
  const call = w.call(task())
  call.input.machine = other
  assert.deepEqual((await w.check(call)).readers, [other])
  await w.put('note', 'note_1', {restrictedTo: [other]})
  const named = w.call(referred())
  refused(await w.check(named), 'not_found', '5')
  named.input.machine = other
  passed(await w.check(named))
})

test('the readers of a step of a turn are those that turnReaders gives for the host of the newest call, the target of the run and this coordinator', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const read = seeded => w.stepCall(seeded, {action: 'notes.read', input: {note: 'note_1'}, ask: null})
  const readers = async seeded => (await w.check(read(seeded))).readers
  // No machine is named: the coordinator reads beside the host, and stands once where it is the host.
  const plain = await w.seedRun()
  assert.deepEqual(await readers(plain), [])
  await w.seedCall(plain, {host: machine})
  assert.deepEqual(await readers(plain), turnReaders({host: machine, target: null, coordinator: machine}))
  assert.deepEqual(await readers(plain), [machine])
  await w.seedCall(plain, {host: other})
  assert.deepEqual(await readers(plain), [other, machine])
  // The request names a machine: that one reads, and the coordinator does not.
  const third = 'a11ce000-0000-4000-8000-000000000004'
  const aimed = await w.seedRun({input: {text: 'Please do the next thing.', machine: third}})
  await w.seedCall(aimed, {host: other})
  assert.deepEqual(await readers(aimed), turnReaders({host: other, target: third, coordinator: machine}))
  assert.deepEqual(await readers(aimed), [other, third])
  // 'mac' is this coordinator.
  const here = await w.seedRun({input: {text: 'Please do the next thing.', machine: 'mac'}})
  await w.seedCall(here, {host: other})
  assert.deepEqual(await readers(here), [other, machine])
})

test("the reader of a provider's tool call is the machine of the launch that the call names", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  await w.seedLaunch(seeded, {on: other})
  await w.seedLaunch(seeded, {operation: 'op_launch_2', on: machine})
  w.found = {run: seeded.run, launch: 'op_launch'}
  const answer = await w.check(w.bridgeCall(seeded))
  passed(answer)
  assert.deepEqual(answer.readers, [other])
})

test("a later check of a provider's tool call counts every machine where the run still has a task as a reader", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  await w.seedLaunch(seeded, {on: other})
  await w.seedLaunch(seeded, {operation: 'op_launch_2', on: machine})
  w.found = {run: seeded.run, launch: 'op_launch'}
  const call = w.bridgeCall(seeded)
  const answer = await w.admit(call, {step: 1})
  const later = await w.check(w.later(call, answer, 'effect'))
  passed(later)
  assert.deepEqual([...later.readers].sort(), [machine, other])
})

// ---------------------------------------------------------------- the key and repeats
test('a bad key is refused after a bad input and before a stale revision', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const call = w.call(referred(2, {key: ''}))
  call.input.extra = 1
  refused(await w.check(call), 'invalid_input', '4')
  delete call.input.extra
  refused(await w.check(call), 'key_required', '5')
  call.key = 'k'.repeat(22)
  refused(await w.check(call), 'stale_revision', '5')
  call.input.references[0].revision = 1
  const first = await w.admit(call)
  assert.equal((await w.check(call)).repeat, first.operation)
  // The same key with another content, and a key past its days: each after the input and before the revision.
  const bad = async code => {
    call.input.references[0].revision = 2
    call.input.extra = 1
    refused(await w.check(call), 'invalid_input', '4')
    delete call.input.extra
    refused(await w.check(call), code, '5')
  }
  call.input.goal = 'Another thing.'
  await bad('key_reused')
  call.input.goal = 'Do the thing.'
  await w.clock.advance((limits.keyDays + 1) * DAY)
  await bad('key_expired')
})

test('a repeat of a finished change is answered before its moved revision is looked at', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const call = w.call(referred())
  const first = await w.admit(call)
  await w.put('note', 'note_1', {revision: 2})
  const again = await w.check(call)
  assert.equal(again.repeat, first.operation)
  refused(await w.check(w.call(referred())), 'stale_revision', '5')
})

test('a turn that asks for the same change twice gets the first operation back', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  const write = index => ({...w.stepCall(seeded), origin: ['step', seeded.run, index, 'none', 0]})
  const first = await w.admit(write(1), {step: 1})
  const again = await w.check(write(2))
  assert.equal(again.repeat, first.operation)
})

test('a step that is known to have had no effect does not stand for a later equal one', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  const write = index => ({...w.stepCall(seeded), origin: ['step', seeded.run, index, 'none', 0]})
  const first = await w.admit(write(1), {step: 1})
  await w.move(seeded.run, 1, 'denied')
  const again = await w.check(write(2))
  passed(again)
  assert.equal(again.repeat, undefined)
  assert.notEqual(again.operation, first.operation)
})

test('equal reads, equal steps of two runs and equal steps of a workflow are not taken for repeats', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const read = {action: 'notes.read', input: {note: 'note_1'}, ask: null}
  const at = (seeded, index, over) => ({...w.stepCall(seeded, over), origin: ['step', seeded.run, index, 'none', 0]})
  const fresh = async (first, second) => {
    const one = await w.admit(first, {step: 1})
    const two = await w.check(second)
    passed(two)
    assert.equal(two.repeat, undefined)
    assert.notEqual(two.operation, one.operation)
  }
  const turn = await w.seedRun()
  await fresh(at(turn, 1, read), at(turn, 2, read))
  const [left, right] = [await w.seedRun(), await w.seedRun()]
  await fresh(at(left, 1), at(right, 1))
  const workflow = await w.seedRun({action: 'automations.run', kind: 'workflow', input: {automation: 'auto_1'}})
  await fresh(at(workflow, 1), at(workflow, 2))
})

// ---------------------------------------------------------------- notes.save
const saveCall = (w, draft, requester = w.owner) => w.call({requester, action: 'notes.save', input: {draft}})

const commitOf = (w, {draft, patchDigest, note = 'note_1'}) =>
  w.operations.commitOf({draft, patchDigest, note, base: 1, version: w.registry.action('notes.save').version})

// A staged draft with its Review changes card open.
async function carded(w, {requester = w.owner, review = requester.origin === 'none', note, over, ...options} = {}) {
  const staged = await w.stageDraft({requester, note, over: {review, ...over}, ...options})
  const handoff = await w.raise(staged.call, staged.answer)
  return {...staged, handoff}
}

test('a save asked for after the owner saved the draft gives that commit back', async () => {
  const w = await gateWorld()
  const staged = await carded(w)
  const pressed = await w.press(staged.handoff, {decision: 'save'})
  passed(pressed)
  await w.keepPress(staged.handoff, pressed)
  await w.append([{type: 'draft.closed', draft: staged.draft, how: 'saved'}])
  const again = await w.check(saveCall(w, staged.draft))
  assert.equal(again.repeat, pressed.operation)
  assert.equal(again.repeat, commitOf(w, staged).operation)
})

const closedAs = (how, code) => async () => {
  const w = await gateWorld()
  const {draft} = await w.stageDraft()
  await w.append([{type: 'draft.closed', draft, how}])
  refused(await w.check(saveCall(w, draft)), code, '5')
}

test('a save of a draft that was discarded is refused with declined', closedAs('discarded', 'declined'))

test('a save of a draft that ran out of time is refused with expired', closedAs('expired', 'expired'))

test('a save asked for while the commit runs, is unknown or is paused gives that commit back', async () => {
  for (const moves of [[], ['unknown'], ['blocked']]) {
    const w = await gateWorld()
    const staged = await carded(w)
    const pressed = await w.press(staged.handoff, {decision: 'save'})
    await w.keepPress(staged.handoff, pressed)
    for (const to of moves) await w.move(staged.handoff.run, 1, to)
    const again = await w.check(saveCall(w, staged.draft))
    assert.equal(again.repeat, pressed.operation)
  }
})

test('a second save of a draft that already waits for its card gives the first save back', async () => {
  const w = await gateWorld()
  const staged = await carded(w, {requester: w.agent})
  const first = w.call({requester: w.agent, action: 'notes.save', input: {draft: staged.draft}})
  const answer = await w.admit(first)
  await w.move(first.run, 0, 'waiting')
  const second = await w.check(saveCall(w, staged.draft, w.agent))
  assert.equal(second.repeat, answer.operation)
})

test("the owner's save of an own draft whose card is open gives the draft back with that card", async () => {
  const w = await gateWorld()
  const staged = await carded(w)
  const again = await w.check(saveCall(w, staged.draft))
  assert.equal(again.repeat, staged.answer.operation)
  assert.equal(w.view.waiting({operation: again.repeat})[0].id, staged.handoff.id)
})

test('the commit that Luma takes itself is named by its draft and needs no key', async () => {
  const w = await gateWorld()
  const staged = await w.stageDraft()
  const commit = w.call({
    action: 'notes.save',
    input: {draft: staged.draft},
    channel: null,
    run: staged.call.run,
    origin: ['commit', staged.draft],
    key: null
  })
  const answer = await w.check(commit)
  passed(answer)
  assert.equal(answer.operation, commitOf(w, staged).operation)
  assert.equal(answer.keySha, null)
})

// ---------------------------------------------------------------- revisions and ambiguity
test('a reference that names an older revision is refused with stale_revision and its field', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1', {revision: 2})
  refused(await w.check(w.call(referred(1))), 'stale_revision', '5', 'references.0.revision')
})

test('a reference that names no revision is pinned on the card at the revision where its item stands', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1', {revision: 3})
  const input = {machine, provider: 'synthetic', goal: 'Do the thing.', references: [{kind: 'note', id: 'note_1'}]}
  const answer = await w.check(w.call({requester: w.agent, ...task({input})}))
  passed(answer)
  assert.equal(answer.raise.pinned.find(pin => pin.kind === 'note').revision, 3)
})

const refusing = (w, found) => (w.products.precheck = () => found)

test('a change of an item that moved since it was read is refused with the field that the product names', async () => {
  const w = await gateWorld()
  refusing(w, {ok: false, code: 'stale_revision', place: null, at: 'base_revision', candidates: []})
  refused(await w.check(w.call()), 'stale_revision', '5', 'base_revision')
})

const found = (id, title) => ({
  kind: 'note',
  author: {kind: 'owner', id: 'a11ce000-0000-4000-8000-00000000000a', label: 'none'},
  at: 0,
  value: {title},
  source: {kind: 'note', id, revision: 1, sha: 'sha_' + id},
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})
const two = [found('note_1', 'One'), found('note_2', 'Two')]
const fitsTwo = (w, place) => refusing(w, {ok: false, code: 'ambiguous', place, candidates: two, at: null})

test('a named target that two items fit is refused with ambiguous and its candidates, and reserves nothing', async () => {
  const w = await gateWorld()
  fitsTwo(w, 'target')
  const answer = await w.check(w.call())
  refused(answer, 'ambiguous', '5')
  assert.deepEqual(answer.candidates, two)
  assert.deepEqual(
    answer.entries.map(entry => entry.type),
    ['activity']
  )
})

test('a query that two items fit becomes a choice with its candidates and reserves its operation', async () => {
  const w = await gateWorld()
  fitsTwo(w, 'query')
  const call = w.call({action: 'notes.search', input: {text: 'a'}, ask: null})
  const answer = await w.check(call)
  passed(answer)
  assert.equal(answer.needs, 'choice')
  assert.deepEqual(answer.raise.candidates, two)
  assert.ok(answer.entries.some(entry => entry.type === 'operation.reserved' && entry.operation === answer.operation))
})

test('the asker chooses for its own typed query, and the owner chooses for a step of a run', async () => {
  const w = await gateWorld()
  fitsTwo(w, 'query')
  const search = {action: 'notes.search', input: {text: 'a'}, ask: null}
  const own = await w.check(w.call(search))
  assert.deepEqual([own.raise.class, own.raise.answerers], ['ambiguity', 'asker'])
  const step = await w.check(w.stepCall(await w.seedRun(), search))
  assert.deepEqual([step.raise.class, step.raise.answerers], ['question', 'owner'])
})

test('what the limits refuse, the gate refuses with the same code and reserves nothing', async () => {
  const w = await gateWorld()
  for (const [code, ask] of [
    ['budget_reached', {...asks.draft, draftBytes: limits.drafts.bytes + 1}],
    ['unpriced_route', {...asks.command, money: 5}]
  ]) {
    const answer = await w.check(w.call({requester: w.agent, ask}))
    refused(answer, code, '6')
    assert.deepEqual(
      answer.entries.map(entry => entry.type),
      ['activity']
    )
  }
})

test('a call that states nothing to reserve is judged by no limit of use and gets no reservation', async () => {
  const w = await gateWorld()
  w.limits.fits = () => assert.fail('no limit of use is asked')
  const answer = await w.check(w.call({requester: w.agent, ask: null}))
  passed(answer)
  assert.equal(answer.reservation, null)
  assert.ok(answer.entries.every(entry => entry.type !== 'limit.reserved'))
})

test('a request for which no route is left is refused at the last check and raises no card', async () => {
  const w = await gateWorld()
  w.routes = []
  const answer = await w.check(w.call({requester: w.agent, ...task()}))
  refused(answer, 'unsupported', '7')
  assert.equal(answer.raise, null)
  assert.deepEqual(
    answer.entries.map(entry => entry.type),
    ['activity']
  )
})

test('a request whose card cannot be shown is refused at the last check and reserves nothing', async () => {
  const w = await gateWorld()
  w.cards.card = () => ({ok: false, code: 'text_not_displayable'})
  const answer = await w.check(w.call({requester: w.agent, ...task()}))
  refused(answer, 'text_not_displayable', '7')
  assert.deepEqual(
    answer.entries.map(entry => entry.type),
    ['activity']
  )
})

// A connection's task, admitted with its card raised.
async function asking(w, requester = w.agent, over = {}) {
  const call = w.call({requester, ...task(), ...over})
  const answer = await w.admit(call)
  assert.equal(answer.needs, 'press')
  return {call, answer, handoff: await w.raise(call, answer)}
}

test('a declined and a still open request are refused under a new key, and the open one is named', async () => {
  const w = await gateWorld()
  const {answer, handoff} = await asking(w)
  const again = () => w.call({requester: w.agent, ...task()})
  const open = await w.check(again())
  refused(open, 'possible_repeat', '7')
  assert.equal(open.operation, answer.operation)
  await w.answer(handoff, {decision: 'decline'})
  const made = await w.journal.transact(view => ({value: w.operations.declined(view, handoff.id)}))
  await w.append(made.entries)
  refused(await w.check(again()), 'declined', '7')
})

// ---------------------------------------------------------------- the press rule
test("a connection's change with a review waits for the owner's press, and the owner's does not", async () => {
  const w = await gateWorld()
  const agents = await w.check(w.call({requester: w.agent, ...task()}))
  assert.deepEqual([agents.needs, agents.needsApprover, agents.raise.class], ['press', true, 'start'])
  const owners = await w.check(w.call(task()))
  assert.deepEqual([owners.needs, owners.needsApprover, owners.raise], ['none', false, null])
})

test("an owner's action that asks for a review on request waits only where a review was asked for", async () => {
  const w = await gateWorld()
  assert.equal((await w.check(w.call(task()))).needs, 'none')
  assert.equal((await w.check(w.call({...task(), review: true}))).needs, 'press')
})

const timer = {action: 'devices.run.timer', input: {machine, action: 'timer', seconds: 60}}

test("an owner's action whose rule is to always ask waits for the owner's own press", async () => {
  const w = await gateWorld()
  const answer = await w.check(w.call(timer))
  passed(answer)
  assert.deepEqual([answer.needs, answer.raise.class], ['press', 'approval'])
})

test("a connection's local-only request in words needs no press", async () => {
  const w = await gateWorld()
  w.routes = [route({type: 'local'})]
  const ask = local => words(w, w.agent, 'chat_agent', {input: {text: 'Go on.', chat: 'chat_agent', local_only: local}})
  assert.equal((await w.check(ask(true))).needs, 'none')
  assert.equal((await w.check(ask(false))).needs, 'press')
})

const newNote = {action: 'notes.draft.new', input: {title: 'A title'}, ask: asks.draft}

test("a draft is never held back, and a connection's draft brings its Review changes card", async () => {
  const w = await gateWorld()
  const answer = await w.check(w.call({requester: w.agent, ...newNote}))
  assert.equal(answer.needs, 'none')
  assert.deepEqual([answer.raise.class, answer.raise.control], ['save', 'save-discard'])
})

test("the owner's draft brings a card only where the owner asked to look first", async () => {
  const w = await gateWorld()
  assert.equal((await w.check(w.call(newNote))).raise, null)
  const asked = await w.check(w.call({...newNote, review: true}))
  assert.equal(asked.raise.class, 'save')
  assert.equal(asked.needs, 'none')
})

test("a note drafted in an owner's run that read something restricted waits for the owner's Save", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  assert.equal((await w.check(w.stepCall(seeded, newNote))).raise, null)
  await w.seedCall(seeded, {restrictedTo: [machine]})
  const answer = await w.check(w.stepCall(seeded, newNote))
  assert.equal(answer.raise.class, 'save')
  assert.equal(answer.admission.review, true)
})

const address = 'https://example.com/'
const page = (over = {}) => ({action: 'web.read', input: {address}, ask: asks.address, ...over})
const step = (w, seeded, index, over) => ({...w.stepCall(seeded, over), origin: ['step', seeded.run, index, 'none', 0]})

test('an address that was pressed needs no second press in its run, and needs one in another run', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.agent})
  const first = step(w, seeded, 1, page())
  const answer = await w.admit(first, {step: 1})
  assert.equal(answer.needs, 'press')
  const handoff = await w.raise(first, answer, {step: 1})
  await w.answer(handoff)
  assert.equal((await w.check(step(w, seeded, 2, page()))).needs, 'none')
  assert.equal((await w.check(step(w, await w.seedRun({requester: w.agent}), 1, page()))).needs, 'press')
})

test("an address that the model composed in the owner's turn needs a press, and no other read does", async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const seeded = await w.seedRun()
  assert.equal((await w.check(w.stepCall(seeded, page({review: 'address'})))).needs, 'press')
  assert.equal((await w.check(w.stepCall(seeded, page()))).needs, 'none')
  const read = {action: 'notes.read', input: {note: 'note_1'}, ask: null, review: 'address'}
  assert.equal((await w.check(w.stepCall(seeded, read))).needs, 'none')
})

test("after outside text, a step of the owner's turn with an effect waits for a press, and a draft gets a card", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  assert.equal((await w.check(w.stepCall(seeded))).needs, 'none')
  assert.equal((await w.check(w.stepCall(seeded, {review: true}))).needs, 'press')
  const draft = await w.check(w.stepCall(seeded, {...newNote, review: true}))
  assert.deepEqual([draft.needs, draft.raise.class], ['none', 'save'])
})

test("a provider's tool call waits for a look first where the task that started the provider asked for one", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  const started = w.stepCall(seeded, {...task(), review: true})
  const operation = (await w.admit(started, {step: 1})).operation
  await w.seedLaunch(seeded, {under: operation})
  const call = w.bridgeCall(seeded, task({input: {machine, provider: 'synthetic', goal: 'Another thing.'}}))
  const answer = await w.check(call)
  passed(answer)
  assert.equal(answer.admission.review, true)
  assert.equal(answer.needs, 'press')
})

test('a read that needs a press reserves its operation, so that its card has something to stand on', async () => {
  const w = await gateWorld()
  const answer = await w.check(w.call({requester: w.agent, ...page()}))
  assert.equal(answer.needs, 'press')
  assert.ok(answer.raise)
  assert.ok(answer.entries.some(entry => entry.type === 'operation.reserved' && entry.operation === answer.operation))
})

const held = answer => answer.entries.filter(entry => entry.type === 'limit.reserved')

test('a call that waits for a press holds no run place and counts as one card', async () => {
  const w = await gateWorld()
  const answer = await w.check(w.call({requester: w.agent, ...task()}))
  assert.equal(answer.needs, 'press')
  const [reservation] = held(answer)
  assert.deepEqual([reservation.runs, reservation.raises], [0, 1])
})

test('a read that asks the owner counts one card and nothing else, and a choice of the asker counts no card', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.agent})
  fitsTwo(w, 'query')
  const search = {action: 'notes.search', input: {text: 'a'}, ask: null}
  const answer = await w.check(w.stepCall(seeded, search))
  assert.equal(answer.needs, 'choice')
  const [reservation] = held(answer)
  const counted = Object.keys(asks.command).filter(name => name !== 'money' && reservation[name])
  assert.deepEqual(counted, ['raises'])
  assert.equal(reservation.raises, 1)
  const chosen = await w.check(w.call({requester: w.agent, action: 'notes.search', input: {text: 'a'}}))
  assert.equal(chosen.needs, 'choice')
  assert.equal(held(chosen)[0].raises, 0)
})

test("a save that waits on its draft's card raises and counts no second card", async () => {
  const w = await gateWorld()
  const staged = await carded(w, {requester: w.agent})
  const answer = await w.check(saveCall(w, staged.draft, w.agent))
  passed(answer)
  assert.equal(answer.needs, 'press')
  assert.equal(answer.raise, null)
  assert.equal(held(answer)[0].raises, 0)
})

// ---------------------------------------------------------------- the card
test('a card pins the references, the note, the draft, the chat and the route as they stood', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1', {revision: 2})
  const pins = answer => answer.raise.pinned.map(pin => pin.kind)
  const started = await w.check(w.call({requester: w.agent, ...referred(2, {chat: 'chat_agent'})}))
  assert.deepEqual(pins(started), ['note', 'chat', 'route'])
  assert.equal(started.raise.pinned[0].revision, 2)
  const draft = await w.check(
    w.call({
      requester: w.agent,
      action: 'notes.draft.change',
      input: {note: 'note_1', base_revision: 2, content: 'new'},
      ask: asks.draft
    })
  )
  assert.deepEqual(pins(draft), ['note', 'draft'])
  assert.equal(draft.raise.pinned[0].revision, 2)
})

test('a card lasts 24 hours, that of a device action 15 minutes, and that of a draft as long as the draft', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const lasts = answer => answer.raise.expires - w.clock.now()
  assert.equal(lasts(await w.check(w.call({requester: w.agent, ...task()}))), 24 * 3_600_000)
  assert.equal(lasts(await w.check(w.call(timer))), 15 * 60_000)
  const draft = await w.check(w.call({requester: w.agent, ...newNote}))
  assert.equal(lasts(draft), limits.drafts.days * DAY)
  const staged = await w.stageDraft({requester: w.agent})
  await w.clock.advance(DAY)
  const call = w.later(staged.call, staged.answer, 'effect')
  assert.equal((await w.check(call)).raise.expires, w.view.draft(staged.draft).expires)
})

test("a connection's card for a press or a draft remembers a decline, and a choice and the owner's cards do not", async () => {
  const w = await gateWorld()
  assert.ok((await w.check(w.call({requester: w.agent, ...task()}))).raise.decline)
  assert.ok((await w.check(w.call({requester: w.agent, ...newNote}))).raise.decline)
  assert.equal((await w.check(w.call(timer))).raise.decline, null)
  fitsTwo(w, 'query')
  const choice = await w.check(w.call({requester: w.agent, action: 'notes.search', input: {text: 'a'}, ask: null}))
  assert.equal(choice.raise.decline, null)
})

// The commit that Luma would take for a draft of the owner that had no card.
const committing = (w, staged) =>
  w.call({
    action: 'notes.save',
    input: {draft: staged.draft},
    channel: null,
    run: staged.call.run,
    origin: ['commit', staged.draft],
    key: null
  })

test('a refused commit whose draft has had no card brings that card', async () => {
  const w = await gateWorld()
  const staged = await w.stageDraft()
  w.epoch = 8
  const answer = await w.check(committing(w, staged))
  refused(answer, 'coordinator_offline')
  assert.equal(answer.raise.class, 'save')
})

test('a refused commit whose draft is past its time brings no card', async () => {
  const w = await gateWorld()
  const staged = await w.stageDraft()
  w.epoch = 8
  await w.clock.advance((limits.drafts.days + 1) * DAY)
  const answer = await w.check(committing(w, staged))
  refused(answer, 'coordinator_offline')
  assert.equal(answer.raise, null)
})

test('a commit that may go ahead and whose draft has had no card brings a card in case it does not take effect', async () => {
  const w = await gateWorld()
  const staged = await w.stageDraft()
  const call = committing(w, staged)
  const answer = await w.admit(call, {step: 1})
  const effect = await w.check(w.later(call, answer, 'effect', {origin: ['commit', staged.draft]}))
  passed(effect)
  assert.equal(effect.raise.class, 'save')
})

test('a draft that gets a card is given that card again right before it is staged', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.agent})
  const call = w.stepCall(seeded, newNote)
  const first = await w.admit(call, {step: 1})
  const again = await w.check(w.later(call, first, 'effect'))
  passed(again)
  assert.equal(again.raise.class, 'save')
  assert.equal(again.raise.digest, first.raise.digest)
})

test("a restricted draft's card made again names the machines of its first card, whatever was read since", async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  await w.seedCall(seeded, {restrictedTo: [machine]})
  const call = w.stepCall(seeded, newNote)
  const first = await w.admit(call, {step: 1})
  assert.deepEqual(first.raise.card.limited, [machine])
  await w.raise(call, first, {step: 1, wait: false})
  await w.seedCall(seeded, {restrictedTo: [other]})
  const again = await w.check(w.later(call, first, 'effect'))
  passed(again)
  assert.deepEqual(again.raise.card.limited, [machine])
})

// ---------------------------------------------------------------- the later points
test('an admitted change without a card is refused with stale_revision once its item has moved', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const call = w.call(referred())
  const answer = await w.admit(call)
  assert.equal(answer.raise, null)
  passed(await w.check(w.later(call, answer, 'effect')))
  await w.put('note', 'note_1', {revision: 2})
  refused(await w.check(w.later(call, answer, 'effect')), 'stale_revision', '5')
})

const laterAfter = (spoil, code) => async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent})
  const answer = await w.admit(call)
  passed(await w.check(w.later(call, answer, 'effect')))
  await spoil(w)
  refused(await w.check(w.later(call, answer, 'effect')), code)
}

test(
  'an admitted call is refused before its effect once Connections was turned off',
  laterAfter(w => w.set('connections', false), 'not_connected')
)

test('an admitted call is refused before its effect once its connection was paused or ended', async () => {
  await laterAfter(w => w.hold('pause', 'owner'), 'paused')()
  await laterAfter(w => w.patch({base: 'ended'}), 'ended')()
})

test(
  'an admitted call is refused before its effect once the grant no longer covers it',
  laterAfter(w => w.patch({scopes: grantWith('ask', null)}), 'scope_needed')
)

test(
  'an admitted call is refused before its effect after a coordinator change',
  laterAfter(w => (w.epoch = 8), 'coordinator_offline')
)

// A connection's task that names a note, approved by the owner.
async function approved(w) {
  await w.put('note', 'note_1')
  const asked = await asking(w, w.agent, referred())
  await w.answer(asked.handoff)
  return asked
}

test('an admitted call is refused before its effect once its caller may not read a pinned item', async () => {
  const w = await gateWorld()
  const {call, answer} = await approved(w)
  passed(await w.check(w.later(call, answer, 'effect')))
  await w.put('note', 'note_1', {withheld: true})
  refused(await w.check(w.later(call, answer, 'effect')), 'not_found', '5')
})

test('a held read and a finished answer are checked again before they are sent', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const call = w.call({requester: w.agent, action: 'notes.read', input: {note: 'note_1'}, ask: null})
  const answer = await w.check(call)
  const sent = point => w.check(w.later(call, {...answer, operation: null}, point))
  passed(await sent('held'))
  passed(await sent('send'))
  await w.hold('pause', 'owner')
  refused(await sent('held'), 'paused')
  refused(await sent('send'), 'paused')
})

test('a later check does not count what the call itself has reserved', async () => {
  const w = await gateWorld()
  const first = w.call({requester: w.agent})
  const answer = await w.admit(first)
  await w.admit(w.call({requester: w.agent, input: {chat: 'chat_agent', name: 'b.txt', content: 'y'}}))
  refused(
    await w.check(w.call({requester: w.agent, input: {chat: 'chat_agent', name: 'c.txt', content: 'z'}})),
    'limit_reached',
    '6'
  )
  passed(await w.check(w.later(first, answer, 'effect')))
})

test('a call past its deadline is refused with expired before its effect', async () => {
  const w = await gateWorld()
  const call = w.call({deadline: w.clock.now() + 1000})
  const answer = await w.admit(call)
  passed(await w.check(w.later(call, answer, 'effect')))
  await w.clock.advance(1001)
  refused(await w.check(w.later(call, answer, 'effect')), 'expired')
})

test('a call that needs an approval and has none is refused with needs_person before its effect', async () => {
  const w = await gateWorld()
  const {call, answer} = await asking(w)
  refused(await w.check(w.later(call, answer, 'effect')), 'needs_person')
  refused(await w.check(w.later(call, answer, 'handover')), 'needs_person')
})

test('an approval stops counting with card_changed once a pinned item has changed', async () => {
  const w = await gateWorld()
  const {call, answer} = await approved(w)
  passed(await w.check(w.later(call, answer, 'effect')))
  await w.put('note', 'note_1', {revision: 2, body: {text: 'changed', diagrams: [], published: null}})
  refused(await w.check(w.later(call, answer, 'effect')), 'card_changed')
})

test('an approved Save goes through although its chat went on after the card was made', async () => {
  const w = await gateWorld()
  const staged = await carded(w, {over: {chat: 'chat_1'}})
  assert.ok(staged.handoff.pinned.some(pin => pin.kind === 'chat'))
  await w.answer(staged.handoff, {decision: 'save'})
  await w.put('chat', 'chat_1', {revision: 2, body: {text: 'more', diagrams: [], published: null}})
  const call = committing(w, staged)
  const answer = await w.admit(call, {step: 1})
  passed(await w.check(w.later(call, answer, 'effect', {origin: ['commit', staged.draft]})))
})

test('a commit asks for an approver exactly where its draft has had a card', async () => {
  const w = await gateWorld()
  const plain = await w.stageDraft({note: 'note_1'})
  assert.equal((await w.check(committing(w, plain))).needsApprover, false)
  const carding = await carded(w, {note: 'note_2'})
  assert.equal((await w.check(committing(w, carding))).needsApprover, true)
})

// ---------------------------------------------------------------- the press
const elsewhere = 'a11ce000-0000-4000-8000-0000000000ff'
const person = (w, id) => w.access.stamp(w.view, channel('app', {account: {id, standing: 'owner'}})).requester
const second = w => w.requester('local', {label: 'second'})
const asSecond = call => ({...call, channel: channel('local', {label: 'second'})})

test('a missing card, one of another account and one of another connection are all not_found', async () => {
  const w = await gateWorld()
  await w.connection({id: 'conn_2', label: 'second'})
  const {handoff} = await asking(w)
  refused(await w.press({id: 'hand_none', digest: 'x', run: 'run_none'}), 'not_found', 'press')
  const stranger = person(w, elsewhere)
  const theirs = w.pressCall(handoff, {requester: stranger})
  refused(await w.check({...theirs, channel: channel('app', {account: stranger.account})}), 'not_found', 'press')
  refused(await w.check(asSecond(w.pressCall(handoff, {requester: second(w)}))), 'not_found', 'press')
})

test('a connection may choose on its own question, and is refused with needs_person when it approves a card', async () => {
  const w = await gateWorld()
  fitsTwo(w, 'query')
  const call = w.call({requester: w.agent, action: 'notes.search', input: {text: 'a'}, ask: null})
  const answer = await w.admit(call)
  const question = await w.raise(call, answer)
  assert.equal(question.class, 'ambiguity')
  await w.put('note', 'note_1')
  await w.put('note', 'note_2')
  passed(
    await w.press(question, {
      requester: w.agent,
      decision: 'choose',
      input: {
        handoff: question.id,
        digest: question.digest,
        decision: 'choose',
        choice: 'note_1',
        text: null,
        shown: []
      }
    })
  )
  w.products.precheck = () => ({ok: true})
  const {handoff} = await asking(w)
  refused(await w.press(handoff, {requester: w.agent}), 'needs_person', 'press')
})

test('an answered card gives its stored answer before every later check', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const {answer, handoff} = await asking(w, w.agent, referred())
  await w.answer(handoff)
  const stored = w.view.handoff(handoff.id)
  w.epoch = 8
  await w.put('note', 'note_1', {revision: 2})
  await w.patch({base: 'ended'})
  const again = await w.press(stored)
  assert.deepEqual([again.repeat, again.at], [answer.operation, stored.answeredAt])
})

test('a press with another digest, or on a withdrawn or replaced card, is refused with card_changed', async () => {
  const w = await gateWorld()
  const {handoff} = await asking(w)
  refused(await w.press(handoff, {digest: 'sha256:other'}), 'card_changed', 'press')
  for (const how of ['withdrawn', 'replaced']) {
    const world = await gateWorld()
    const asked = await asking(world)
    await world.append([{type: 'handoff.closed', handoff: asked.handoff.id, how}], [], {
      run: asked.call.run,
      operation: asked.answer.operation
    })
    refused(await world.press(world.view.handoff(asked.handoff.id)), 'card_changed', 'press')
  }
})

test("a press after the card's time is refused with expired, and one at that very moment is not", async () => {
  const w = await gateWorld()
  const {handoff} = await asking(w)
  await w.clock.advance(handoff.expires - w.clock.now())
  passed(await w.press(handoff))
  await w.clock.advance(1)
  refused(await w.press(handoff), 'expired', 'press')
})

test('an approval for a connection that was paused or ended since is refused with the code of that state', async () => {
  for (const [spoil, code] of [
    [w => w.hold('pause', 'owner'), 'paused'],
    [w => w.patch({base: 'ended'}), 'ended']
  ]) {
    const w = await gateWorld()
    const {handoff} = await asking(w)
    passed(await w.press(handoff))
    await spoil(w)
    refused(await w.press(handoff), code)
  }
})

test('an approval of a start from before a coordinator change is refused with coordinator_offline', async () => {
  const w = await gateWorld()
  const {handoff} = await asking(w, w.owner, {review: true})
  w.epoch = 8
  refused(await w.press(handoff), 'coordinator_offline', '3')
})

test('a decline and a discard pass although the items moved and the coordinator changed', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const start = await asking(w, w.agent, referred())
  const staged = await carded(w, {note: 'note_2'})
  w.epoch = 8
  await w.put('note', 'note_1', {revision: 2})
  await w.put('note', 'note_2', {revision: 2})
  passed(await w.press(start.handoff, {decision: 'decline'}))
  passed(await w.press(staged.handoff, {decision: 'discard'}))
})

test('a Save of a draft from before a coordinator change is refused, and a Discard is still possible', async () => {
  const w = await gateWorld()
  const staged = await carded(w)
  w.epoch = 8
  refused(await w.press(staged.handoff, {decision: 'save'}), 'coordinator_offline', '3')
  passed(await w.press(staged.handoff, {decision: 'discard'}))
})

test('a Save whose note has moved is refused with stale_revision and records nothing', async () => {
  const w = await gateWorld()
  const staged = await carded(w)
  refusing(w, {ok: false, code: 'stale_revision', place: null, at: 'base_revision', candidates: []})
  const answer = await w.press(staged.handoff, {decision: 'save'})
  refused(answer, 'stale_revision', '5')
  assert.deepEqual(
    answer.entries.map(entry => entry.type),
    ['activity']
  )
})

const reservedIn = answer => answer.entries.filter(entry => entry.type === 'operation.reserved')

test("a Save on a draft's card reserves its commit once, in the answer to the press", async () => {
  const w = await gateWorld()
  const staged = await carded(w)
  const pressed = await w.press(staged.handoff, {decision: 'save'})
  passed(pressed)
  assert.deepEqual(
    reservedIn(pressed).map(entry => entry.operation),
    [commitOf(w, staged).operation]
  )
  await w.keepPress(staged.handoff, pressed)
  await w.answer(staged.handoff, {decision: 'save'})
  const again = await w.press(w.view.handoff(staged.handoff.id), {decision: 'save'})
  assert.equal(again.repeat, pressed.operation)
  assert.equal(again.entries.length, 0)
})

// A connection's draft card with the connection's notes.save waiting on it.
async function waitingSave(w) {
  const staged = await carded(w, {requester: w.agent})
  const save = w.call({requester: w.agent, action: 'notes.save', input: {draft: staged.draft}})
  await w.admit(save)
  return {...staged, save}
}

test('a Save commits for the connection whose save waits, and for the owner once that one is not active', async () => {
  const w = await gateWorld()
  const staged = await waitingSave(w)
  await w.move(staged.save.run, 0, 'waiting')
  const first = await w.press(staged.handoff, {decision: 'save'})
  passed(first)
  assert.equal(first.admission.connection, 'conn_1')
  await w.hold('pause', 'owner')
  const after = await w.press(staged.handoff, {decision: 'save'})
  passed(after)
  assert.equal(after.admission.connection, 'none')
  assert.equal(after.admission.via, 'app')
})

test("a Save on a draft's card also answers a save that a refusal left blocked while the card is open", async () => {
  const w = await gateWorld()
  const staged = await waitingSave(w)
  await w.move(staged.save.run, 0, 'blocked', 'stale_revision')
  const pressed = await w.press(staged.handoff, {decision: 'save'})
  passed(pressed)
  assert.equal(pressed.admission.connection, 'conn_1')
})

const settle = (w, operation) =>
  w.append(
    w.view.reservations(operation).map(held => ({
      type: 'limit.settled',
      reservation: held.reservation,
      used: null,
      bound: true
    })),
    [],
    {operation}
  )

test('a press that lets a run go takes a run place, and with none free it is refused and the card stays', async () => {
  const w = await gateWorld()
  const {handoff} = await asking(w)
  const write = name => w.call({requester: w.agent, input: {chat: 'chat_agent', name, content: 'x'}})
  const one = await w.admit(write('b.txt'))
  await w.admit(write('c.txt'))
  refused(await w.press(handoff), 'limit_reached', '6')
  assert.equal(w.view.handoff(handoff.id).state, 'open')
  await settle(w, one.operation)
  const answer = await w.press(handoff)
  passed(answer)
  assert.equal(held(answer)[0].runs, 1)
})

test('an approval of a read, or in a run that already holds its place, takes no run place', async () => {
  const w = await gateWorld()
  const call = w.call({requester: w.agent, ...page()})
  const read = await w.admit(call)
  const answer = await w.press(await w.raise(call, read))
  passed(answer)
  assert.deepEqual(held(answer), [])

  const seeded = await w.seedRun({requester: w.agent})
  await w.admit(step(w, seeded, 1), {step: 1})
  const started = step(w, seeded, 2, task())
  const asked = await w.admit(started, {step: 2})
  const going = await w.press(await w.raise(started, asked, {step: 2}))
  passed(going)
  assert.deepEqual(held(going), [])
})

// A card of a kind that the gate cannot make, raised on the operation of an admitted task.
async function prompted(w, asked, over) {
  const raise = {
    reason: null,
    target: asked.answer.target,
    card: {title: 'Synthetic'},
    digest: 'sha256:prompt',
    pinned: [{kind: 'note', id: 'note_1', revision: 1, sha: 'x'}],
    decline: null,
    prompt: null,
    expires: w.clock.now() + DAY,
    private: false,
    answerers: 'owner',
    candidates: [],
    ...over
  }
  return w.raise(asked.call, {...asked.answer, raise}, {wait: false})
}

test("a provider's prompt and a person's step are answered with no run place and with moved references", async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const asked = await asking(w, w.agent, referred())
  const provider = await prompted(w, asked, {class: 'provider-prompt', control: 'press', prompt: 'prompt_1'})
  const personStep = await prompted(w, asked, {class: 'question', control: 'answer'})
  await w.put('note', 'note_1', {revision: 2, body: {text: 'moved', diagrams: [], published: null}})
  const write = name => w.call({requester: w.agent, input: {chat: 'chat_agent', name, content: 'x'}})
  await w.admit(write('b.txt'))
  await w.admit(write('c.txt'))
  for (const [handoff, decision] of [
    [provider, 'approve'],
    [personStep, 'answer']
  ]) {
    const answer = await w.press(handoff, {decision})
    passed(answer)
    assert.deepEqual(held(answer), [])
  }
})

test('a press on a start whose named reference has moved is refused with stale_revision', async () => {
  const w = await gateWorld()
  await w.put('note', 'note_1')
  const {handoff} = await asking(w, w.agent, referred())
  await w.put('note', 'note_1', {revision: 2})
  refused(await w.press(handoff), 'stale_revision', '5', 'references.0.revision')
})

test('the answer to an approval holds the card as it would be made now', async () => {
  const w = await gateWorld()
  const call = step(w, await w.seedRun(), 1, timer)
  const answer = await w.admit(call, {step: 1})
  const handoff = await w.raise(call, answer, {step: 1})
  const pressed = await w.press(handoff)
  passed(pressed)
  assert.equal(pressed.raise.class, 'approval')
  assert.equal(pressed.raise.digest, handoff.digest)
})

test('a start card whose route changed is made again with the new route, and one whose route stands is not', async () => {
  const w = await gateWorld()
  const call = step(w, await w.seedRun({requester: w.agent}), 1, task())
  const answer = await w.admit(call, {step: 1})
  const handoff = await w.raise(call, answer, {step: 1})
  const stands = await w.press(handoff)
  assert.equal(stands.raise.digest, handoff.digest)
  w.routes = [route({revision: 2, model: 'model_2'})]
  const changed = await w.press(handoff)
  passed(changed)
  assert.equal(changed.raise.card.model, 'model_2')
  assert.notEqual(changed.raise.digest, handoff.digest)
})

test('a start card that is made again keeps the effort that the first one showed', async () => {
  const w = await gateWorld()
  w.routes = [route({effort: 'low'})]
  const {answer, handoff} = await asking(w)
  assert.equal(answer.raise.card.effort, 'low')
  w.routes = [route({effort: 'high'})]
  assert.equal((await w.press(handoff)).raise.card.effort, 'low')
})

test('the card of a workflow keeps the ceiling that was reserved for it, at the press too', async () => {
  const w = await gateWorld()
  await w.put('automation', 'auto_1')
  const call = w.call({
    action: 'automations.run',
    input: {automation: 'auto_1', revision: 1},
    ask: {...asks.workflow, calls: 3, wallMs: 1000, outputBytes: 500},
    review: true
  })
  const answer = await w.admit(call)
  assert.deepEqual(answer.raise.card.ceiling, {calls: 3, wallMs: 1000, outputBytes: 500, hold: 'none'})
  const pressed = await w.press(await w.raise(call, answer))
  passed(pressed)
  assert.deepEqual(pressed.raise.card.ceiling, answer.raise.card.ceiling)
})

// ---------------------------------------------------------------- the entries that start nothing
// A CALL of an entry that starts nothing.
const entry = (w, name, operation, requester = w.owner, over = {}) =>
  w.call({requester, entry: name, action: null, input: {}, operation, key: null, ask: null, run: null, ...over})

const without = (w, tool) => {
  const real = w.access.rights
  w.access.rights = (view, requester) => {
    const rights = real(view, requester)
    rights.actions.delete(tool)
    return rights
  }
  return () => (w.access.rights = real)
}

test('a connection needs the matching tool in its grant to check, steer, pause, continue or stop a run', async () => {
  const w = await gateWorld()
  const {operation} = await w.admit(w.call({requester: w.agent}))
  const steer = entry(w, 'steer', operation, w.agent, {input: {operation, text: 'And this.'}, key: 'k'.repeat(22)})
  for (const [tool, call] of [
    ['luma.check', entry(w, 'inspect', operation, w.agent)],
    ['luma.steer', steer],
    ['luma.pause', entry(w, 'pause', operation, w.agent)],
    ['luma.continue', entry(w, 'continue', operation, w.agent)],
    ['luma.stop', entry(w, 'stop', operation, w.agent)],
    ['luma.stop', entry(w, 'withdraw', operation, w.agent)]
  ]) {
    passed(await w.check(call))
    const restore = without(w, tool)
    refused(await w.check(call), 'scope_needed', '4')
    restore()
  }
})

test('a connection may ask what Luma offers it without any tool for that in its grant', async () => {
  const w = await gateWorld()
  await w.patch({scopes: []})
  w.access.rights = () => ({
    actions: new Set(),
    scopes: new Set(),
    targets: new Map(),
    providers: new Set(),
    universes: new Set(),
    automations: new Map()
  })
  passed(await w.check(entry(w, 'describe', null, w.agent)))
})

test('a connection reaches its own operations and the commit of its own draft, and no other', async () => {
  const w = await gateWorld()
  await w.connection({id: 'conn_2', label: 'second'})
  const outsider = second(w)
  await w.put('chat', 'chat_2', {ownerOfChat: actor(outsider)})
  const mine = await w.admit(w.call({requester: w.agent}))
  await settle(w, mine.operation)
  const theirCall = asSecond(w.call({requester: outsider, input: {chat: 'chat_2', name: 'a.txt', content: 'x'}}))
  const theirs = await w.admit(theirCall)
  await settle(w, theirs.operation)
  const staged = await carded(w, {requester: w.agent})
  const pressed = await w.press(staged.handoff, {decision: 'save'})
  await w.keepPress(staged.handoff, pressed)
  passed(await w.check(entry(w, 'inspect', mine.operation, w.agent)))
  passed(await w.check(entry(w, 'inspect', pressed.operation, w.agent)))
  refused(await w.check(entry(w, 'inspect', theirs.operation, w.agent)), 'not_found', '5')
  refused(await w.check(asSecond(entry(w, 'inspect', pressed.operation, outsider))), 'not_found', '5')
})

test('a run reaches the operations of that run alone', async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.owner)
  const own = await w.admit(step(w, seeded, 1), {step: 1})
  const away = await w.seedRun()
  const foreign = await w.admit(step(w, away, 1), {step: 1})
  const look = operation => w.bridgeCall(seeded, {entry: 'inspect', action: null, operation, ask: null})
  passed(await w.check(look(own.operation)))
  refused(await w.check(look(foreign.operation)), 'not_found', '5')
})

test('a paired device and a schedule reach the operations that they asked for themselves, and no other', async () => {
  const w = await gateWorld()
  const owners = await w.admit(w.call())
  const write = (requester, name) => w.call({requester, input: {chat: 'chat_1', name, content: 'x'}})
  const devices = await w.admit(write(w.device, 'b.txt'))
  // A schedule starts only what its own row says, under the key of an occurrence.
  const scheduled = write(w.schedule, 'c.txt')
  const body = {
    status: 'active',
    automation: null,
    timing: {cadence: 'daily', firstAt: '2027-01-01T09:00:00.000Z', timeZone: 'UTC', minutes: null},
    template: {action: scheduled.action, input: scheduled.input, pin: null, budget: null},
    ceiling: null,
    exact: null,
    reviewed: null
  }
  const offered = w.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)
  const consent = {sha: consentSha({body}), grant: grantOf(w.view, body.template, offered)}
  await w.put('schedule', w.schedule.id, {body: {...body, consent}})
  const about = {kind: 'schedule', id: w.schedule.id}
  const schedules = await w.admit({...scheduled, about, key: 'occ_' + 'o'.repeat(43)})
  passed(await w.check(entry(w, 'inspect', devices.operation, w.device)))
  passed(await w.check(entry(w, 'inspect', schedules.operation, w.schedule)))
  for (const [requester, operation] of [
    [w.device, owners.operation],
    [w.device, schedules.operation],
    [w.schedule, owners.operation],
    [w.schedule, devices.operation]
  ])
    refused(await w.check(entry(w, 'inspect', operation, requester)), 'not_found', '5')
})

test("the owner's app and portal reach every operation of the owner's account", async () => {
  const w = await gateWorld()
  const agents = await w.admit(w.call({requester: w.agent}))
  const devices = await w.admit(w.call({requester: w.device}))
  for (const requester of [w.owner, w.portal])
    for (const {operation} of [agents, devices]) passed(await w.check(entry(w, 'inspect', operation, requester)))
})

test('nobody reaches an operation of another account, by any entry', async () => {
  const w = await gateWorld()
  const {operation} = await w.admit(w.call())
  const stranger = person(w, elsewhere)
  for (const name of ['inspect', 'steer', 'pause', 'continue', 'stop', 'withdraw', 'reconcile', 'answer']) {
    const call = entry(w, name, operation, stranger)
    refused(await w.check({...call, channel: channel('app', {account: stranger.account})}), 'not_found', '5')
  }
})

test("only the owner's app and portal may ask to settle an unknown outcome", async () => {
  const w = await gateWorld()
  const owners = await w.admit(w.call())
  const agents = await w.admit(w.call({requester: w.agent}))
  const devices = await w.admit(w.call({requester: w.device}))
  for (const requester of [w.owner, w.portal]) passed(await w.check(entry(w, 'reconcile', owners.operation, requester)))
  refused(await w.check(entry(w, 'reconcile', agents.operation, w.agent)), 'needs_person', '4')
  refused(await w.check(entry(w, 'reconcile', devices.operation, w.device)), 'needs_person', '4')
})

test('a connection whose grant was narrowed gets a refusal and no result for an older operation', async () => {
  const w = await gateWorld()
  const {operation} = await w.admit(w.call({requester: w.agent}))
  passed(await w.check(entry(w, 'inspect', operation, w.agent)))
  await w.patch({scopes: grantWith('ask', grant => ({actions: grant.actions.filter(id => id !== 'files.write')}))})
  const answer = await w.check(entry(w, 'inspect', operation, w.agent))
  refused(answer, 'scope_needed', '4')
  assert.equal(answer.operation, null)
})

test('a steer needs a key, and its answer names the operation of that key', async () => {
  const w = await gateWorld()
  const {operation} = await w.admit(w.call())
  const input = {operation, text: 'And this.'}
  const steer = key => entry(w, 'steer', operation, w.owner, {input, key})
  refused(await w.check(steer('')), 'key_required', '5')
  const first = await w.check(steer('k'.repeat(22)))
  passed(first)
  assert.notEqual(first.operation, operation)
  assert.equal((await w.check(steer('k'.repeat(22)))).operation, first.operation)
  assert.notEqual((await w.check(steer('j'.repeat(22)))).operation, first.operation)
})

// An answer that waited, asked again before it goes out.
const waited = (w, name, operation, requester, over) =>
  w.check({...entry(w, name, operation, requester, over), point: 'held', channel: null})

test('a person who asked or pressed still hears the outcome after a coordinator change', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun()
  const {operation} = await w.admit(step(w, seeded, 1), {step: 1})
  w.epoch = 8
  for (const name of ['inspect', 'answer']) {
    const answer = await waited(w, name, operation, w.owner, {run: seeded.run})
    passed(answer)
    assert.equal(answer.operation, operation)
  }
})

test("a provider's tool call that waited over a coordinator change gets no result", async () => {
  const w = await gateWorld()
  const seeded = await inRun(w, w.owner)
  const {operation} = await w.admit(step(w, seeded, 1), {step: 1})
  const bridged = w.bridgeCall(seeded).requester
  const look = () => waited(w, 'inspect', operation, bridged, {run: seeded.run})
  passed(await look())
  w.epoch = 8
  refused(await look(), 'coordinator_offline', '3')
})

test('an answer that waited is not given once its connection was paused or ended', async () => {
  for (const [spoil, code] of [
    [w => w.hold('pause', 'owner'), 'paused'],
    [w => w.patch({base: 'ended'}), 'ended']
  ]) {
    const w = await gateWorld()
    const {operation} = await w.admit(w.call({requester: w.agent}))
    passed(await waited(w, 'inspect', operation, w.agent))
    await spoil(w)
    refused(await waited(w, 'inspect', operation, w.agent), code)
  }
})

test('a paired device hears the repeat that the gate gave it, and no other operation of another actor', async () => {
  const w = await gateWorld()
  const {operation} = await w.admit(w.call())
  passed(await waited(w, 'inspect', operation, w.device, {repeated: true}))
  refused(await waited(w, 'inspect', operation, w.device), 'not_found', '5')
})

// ---------------------------------------------------------------- continue
// A task that was admitted and then left blocked, its reservation settled.
async function blockedTask(w, requester = w.owner, over = {}, {answer: press = null} = {}) {
  const call = w.call({requester, ...task(), ...over})
  const answer = await w.admit(call)
  if (press) {
    const handoff = await w.raise(call, answer)
    await w.answer(handoff)
    await w.move(call.run, 0, 'running')
    await w.move(call.run, 'run', 'running')
  }
  await settle(w, answer.operation)
  await w.move(call.run, 0, 'blocked', 'busy')
  await w.move(call.run, 'run', 'blocked', 'busy')
  return {call, operation: answer.operation, run: call.run}
}

const go = (w, {operation, run}, requester = w.owner) => entry(w, 'continue', operation, requester, {run})

const nothingReserved = answer => {
  passed(answer)
  assert.equal(answer.reservation, null)
  assert.deepEqual(answer.entries, [])
}

test("the owner's continue of a blocked machine task reserves its next attempt", async () => {
  const w = await gateWorld()
  const blocked = await blockedTask(w)
  const answer = await w.check(go(w, blocked))
  passed(answer)
  assert.equal(answer.needs, 'none')
  const [next] = held(answer)
  assert.deepEqual([next.operation, next.runs, next.dispatches], [blocked.operation, 1, 1])
  assert.equal(next.reservation, answer.reservation)
})

test('the continue of a blocked task is refused with the code that the task itself would get now', async () => {
  const gone = await gateWorld()
  const first = await blockedTask(gone)
  gone.catalogue.machine = () => null
  refused(await gone.check(go(gone, first)), 'not_found', '4')

  const moved = await gateWorld()
  await moved.put('note', 'note_1')
  const stale = await blockedTask(moved, moved.owner, referred())
  await moved.put('note', 'note_1', {revision: 2})
  refused(await moved.check(go(moved, stale)), 'stale_revision', '5')

  const narrowed = await gateWorld()
  const third = await blockedTask(narrowed, narrowed.agent)
  await narrowed.patch({scopes: grantWith('tasks:run', null)})
  refused(await narrowed.check(go(narrowed, third)), 'scope_needed', '4')
})

const newCard = answer => {
  passed(answer)
  assert.deepEqual([answer.needs, answer.needsApprover, answer.raise?.class], ['press', true, 'start'])
  const [next] = held(answer)
  assert.deepEqual([next.runs, next.raises], [0, 1])
}

test("the continue of a connection's blocked task brings a new card and takes no run place", async () => {
  const w = await gateWorld()
  const blocked = await blockedTask(w, w.agent)
  newCard(await w.check(go(w, blocked)))
})

test('a blocked task of the owner that was to be looked at first, and was never approved, brings a new card', async () => {
  const w = await gateWorld()
  newCard(await w.check(go(w, await blockedTask(w, w.owner, {review: true}))))
  const approvedOne = await gateWorld()
  const blocked = await blockedTask(approvedOne, approvedOne.owner, {review: true}, {answer: true})
  const answer = await approvedOne.check(go(approvedOne, blocked))
  passed(answer)
  assert.equal(answer.raise, null)
})

test("only the owner's app and portal start another attempt of a blocked task", async () => {
  const w = await gateWorld()
  const blocked = await blockedTask(w, w.device)
  nothingReserved(await w.check(go(w, blocked, w.device)))
  for (const requester of [w.owner, w.portal])
    assert.equal(held(await w.check(go(w, blocked, requester)))[0].dispatches, 1)
})

// The launch of a step, settled with a report.
async function report(w, seeded, {step: index, operation, outcome = 'reported'}) {
  const at = {run: seeded.run, step: index, operation}
  await w.append(
    [
      {
        type: 'launch.intended',
        launch: launch({operation: 'op_report', run: seeded.run, step: index, machine, workspace: 'ws_1'}),
        attempt: 1,
        label: null
      },
      {
        type: 'launch.settled',
        receipt: receipt({id: 'rcpt_report', operation, outcome}),
        report: null,
        files: [],
        usage: null
      }
    ],
    [],
    at
  )
}

test('a continue of a task that has already reported launches nothing', async () => {
  const w = await gateWorld()
  const blocked = await blockedTask(w)
  await report(w, blocked, {step: 0, operation: blocked.operation})
  nothingReserved(await w.check(go(w, blocked)))
})

// A run with its own step and a task at each further step, each left blocked.
async function withTasks(w, {kind = 'turn', tasks = 1, own = 'done'} = {}) {
  const seeded = await w.seedRun({kind, action: kind === 'workflow' ? 'automations.run' : 'luma.ask'})
  const made = []
  for (let index = 1; index <= tasks; index++) {
    const call = step(w, seeded, index, task())
    call.input = {...call.input, goal: 'Task ' + index}
    const {operation} = await w.admit(call, {step: index})
    await settle(w, operation)
    await w.move(seeded.run, index, 'blocked', 'busy')
    made.push({operation, call})
  }
  if (own) await w.move(seeded.run, 0, own)
  await w.move(seeded.run, 'run', 'blocked', 'busy')
  return {...seeded, tasks: made}
}

test('a workflow that goes on behind a task that has already reported takes a run place', async () => {
  const w = await gateWorld()
  const seeded = await withTasks(w, {kind: 'workflow', own: null})
  const [{operation}] = seeded.tasks
  await report(w, seeded, {step: 1, operation})
  const answer = await w.check(go(w, {operation, run: seeded.run}))
  passed(answer)
  const [next] = held(answer)
  assert.deepEqual([next.runs, next.dispatches, next.operation], [1, 0, seeded.operation])
})

test('a continued workflow or turn takes its newest blocked task, and a machine run the named one', async () => {
  for (const [kind, taken] of [
    ['turn', 1],
    ['workflow', 1],
    ['command', 0]
  ]) {
    const w = await gateWorld()
    const seeded = await withTasks(w, {kind, tasks: 2, own: kind === 'workflow' ? null : 'done'})
    const answer = await w.check(go(w, {operation: seeded.tasks[0].operation, run: seeded.run}))
    passed(answer)
    assert.equal(held(answer)[0].operation, seeded.tasks[taken].operation, kind)
  }
})

test('a blocked task that a later step replaced is not started again', async () => {
  const w = await gateWorld()
  const seeded = await withTasks(w)
  const [first] = seeded.tasks
  const again = {...first.call, origin: ['step', seeded.run, 2, 'none', 0], fresh: w.newId('op_')}
  const later = await w.admit(again, {step: 2})
  assert.notEqual(later.operation, first.operation)
  await settle(w, later.operation)
  await w.move(seeded.run, 2, 'done')
  nothingReserved(await w.check(go(w, {operation: first.operation, run: seeded.run})))
})

test('a turn that was paused in the middle goes on without a new task being reserved', async () => {
  const w = await gateWorld()
  const seeded = await withTasks(w, {own: null})
  await w.move(seeded.run, 0, 'blocked')
  await w.move(seeded.run, 'run', 'running')
  await w.move(seeded.run, 'run', 'blocked')
  const answer = await w.check(go(w, {operation: seeded.operation, run: seeded.run}))
  passed(answer)
  assert.ok(held(answer).every(next => next.dispatches === 0))
  assert.equal(answer.raise, null)
})

// A page that was cut while it was read: a run of the page alone.
async function cutPage(w, {settled = true, reason = 'busy'} = {}) {
  const call = w.call(page())
  const {operation} = await w.admit(call)
  if (settled) await settle(w, operation)
  await w.move(call.run, 0, 'blocked', reason)
  await w.move(call.run, 'run', 'blocked', reason)
  return {operation, run: call.run}
}

test('a continue that reads a page again reserves one fetch, and a run place only where the run has none', async () => {
  for (const [settled, runs] of [
    [true, 1],
    [false, 0]
  ]) {
    const w = await gateWorld()
    const answer = await w.check(go(w, await cutPage(w, {settled})))
    passed(answer)
    const [next] = held(answer)
    assert.deepEqual([next.fetches, next.addresses, next.dispatches, next.runs], [1, 0, 0, runs])
  }
})

// A turn whose page step was cut, its own step left as given.
async function turnWithPage(w, {own, reason = 'busy'} = {}) {
  const seeded = await w.seedRun()
  const {operation} = await w.admit(step(w, seeded, 1, page()), {step: 1})
  await settle(w, operation)
  await w.move(seeded.run, 1, 'blocked', reason)
  if (own) await w.move(seeded.run, 0, own)
  await w.move(seeded.run, 'run', 'blocked', reason)
  return {...seeded, page: operation}
}

test('a page whose card expired and a page of an ended turn are not read again', async () => {
  const expired = await gateWorld()
  nothingReserved(await expired.check(go(expired, await cutPage(expired, {reason: 'expired'}))))
  const ended = await gateWorld()
  nothingReserved(await ended.check(go(ended, await turnWithPage(ended, {own: 'done'}))))
})

test('a blocked task goes before a page of the same run', async () => {
  const w = await gateWorld()
  const seeded = await withTasks(w, {own: null})
  const read = await w.admit(step(w, seeded, 2, page()), {step: 2})
  await settle(w, read.operation)
  await w.move(seeded.run, 2, 'blocked', 'busy')
  await w.move(seeded.run, 0, 'done')
  const answer = await w.check(go(w, {operation: read.operation, run: seeded.run}))
  passed(answer)
  const [next] = held(answer)
  assert.deepEqual([next.dispatches, next.fetches, next.operation], [1, 0, seeded.tasks[0].operation])
})

test('a run whose unknown outcome was settled takes a run place again when any device of the owner continues it', async () => {
  for (const name of ['owner', 'portal', 'device']) {
    const w = await gateWorld()
    const seeded = await w.seedRun({requester: w[name]})
    await w.move(seeded.run, 0, 'unknown')
    await w.move(seeded.run, 0, 'blocked')
    await w.move(seeded.run, 'run', 'unknown')
    await w.move(seeded.run, 'run', 'blocked')
    const answer = await w.check(go(w, {operation: seeded.operation, run: seeded.run}, w[name]))
    passed(answer)
    assert.equal(held(answer)[0].runs, 1, name)
  }
})

test("a workflow continued from a busy person's step takes a run place, and none where its card expired", async () => {
  for (const [reason, runs] of [
    ['busy', [1]],
    ['expired', []]
  ]) {
    const w = await gateWorld()
    const seeded = await w.seedRun({kind: 'workflow', action: 'automations.run', input: {automation: 'auto_1'}})
    await w.append(
      [
        {
          type: 'step.opened',
          index: 1,
          action: 'person.step',
          title: 'Step',
          required: true,
          machine: 'none',
          provider: 'none',
          inputRevision: null
        }
      ],
      [],
      {run: seeded.run, step: 1, operation: seeded.operation}
    )
    await w.move(seeded.run, 1, 'blocked', reason)
    await w.move(seeded.run, 'run', 'blocked', reason)
    const answer = await w.check(go(w, {operation: seeded.operation, run: seeded.run}))
    passed(answer)
    assert.deepEqual(
      held(answer).map(next => next.runs),
      runs
    )
  }
})

// The save of a workflow is a row of an action of today, which takes these fields once its product stands.
function removing() {
  const input = {
    type: 'object',
    properties: {automation: {type: 'string', maxLength: 64}, remove: {type: 'boolean'}},
    required: [],
    additionalProperties: false
  }
  const rows = [...toolRows, ...todayRows].map(row => (row.id === 'workflows.save' ? {...row, input} : row))
  return gateWorld({registry: createRegistry(rows)})
}

test('the removal of a workflow is answered as done to the one who asked, and another call on it is not_found', async () => {
  const w = await removing()
  await w.put('automation', 'flow_1')
  const remove = () => w.call({action: 'workflows.save', input: {automation: 'flow_1', remove: true}})
  const call = remove()
  const answer = await w.admit(call)
  const other = remove()
  const second = await w.admit(other, {step: 0})
  passed(await w.check(w.later(call, answer, 'send')))
  // What the commit leaves: the row as a tombstone that carries the operation.
  await w.put('automation', 'flow_1', {status: 'deleted', operation: answer.operation})
  passed(await w.check(w.later(call, answer, 'send')))
  refused(await w.check(w.later(other, second, 'send')), 'not_found', '5')
  refused(await w.check(remove()), 'not_found', '5')
})

test('automations.draft of the owner raises its card without a review, and a Save pressed on that card is unsupported', async () => {
  const w = await gateWorld()
  const steps = [{title: 'Look', instructions: 'Look at it.', machine, provider: 'synthetic'}]
  const call = w.call({action: 'automations.draft', input: {name: 'Tidy', steps}, ask: asks.draft})
  const answer = await w.admit(call)
  assert.equal(answer.admission.review, true)
  assert.deepEqual([answer.raise?.class, answer.raise?.control], ['save', 'save-discard'])
  const handoff = await w.raise(call, answer)
  refused(await w.press(handoff, {decision: 'save'}), 'unsupported', 'press')
  passed(await w.press(handoff, {decision: 'discard'}))
})

test('a removal sent again with the same key is answered with the first operation, and with another key, by another account or by one who may not read the row it is not_found', async () => {
  const w = await removing()
  await w.put('automation', 'flow_1')
  const remove = over => w.call({action: 'workflows.save', input: {automation: 'flow_1', remove: true}, ...over})
  const call = remove()
  // Without a key: a row that may be read asks for one.
  refused(await w.check({...call, key: null}), 'key_required', '5')
  const answer = await w.admit(call)
  const gone = {status: 'deleted', operation: answer.operation}
  await w.put('automation', 'flow_1', gone)

  const again = await w.check({...call, fresh: 'op_again', run: 'run_again'})
  passed(again)
  assert.equal(again.repeat, answer.operation)
  refused(await w.check(remove()), 'not_found', '5')
  const stranger = person(w, elsewhere)
  const theirs = {...call, requester: stranger, channel: channel('app', {account: stranger.account})}
  refused(await w.check(theirs), 'not_found', '5')

  await w.put('automation', 'flow_1', {...gone, restrictedTo: []})
  refused(await w.check(call), 'not_found', '5')
  // What may not be read is not found before a key is asked for.
  await w.put('automation', 'flow_1', {restrictedTo: []})
  refused(await w.check({...call, key: null}), 'not_found', '5')
})
