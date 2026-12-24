// Contract 5.18, 6 and Contract 5.6, REPORT: a goal over a real host and its journal. The run owner is scripted: it
// opens the run that a start asks for, finds a repeat by its key, and refuses as the gate does for a goal.
import assert from 'node:assert/strict'
import test from 'node:test'
import {holdOf, leftOf} from '../../hub/automation-holds.js'
import {reportOf} from '../../hub/connector-rows.js'
import {actor, refusal} from '../../hub/engine-contract.js'
import {goalKey, startGoal, stateOf} from '../../hub/goal-runs.js'
import {registry} from '../support/gate.js'
import {
  callIntended,
  callSettled,
  connection,
  intended,
  item,
  receipt,
  reserved,
  runOpened,
  settledEffect,
  stateEntry,
  usage
} from '../support/journal-entries.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'

const author = {kind: 'owner', id: account, label: 'none'}
const requester = {
  kind: 'coordinator',
  id: 'm-0',
  account: {id: account, standing: 'owner'},
  constellation: 'c-1',
  workspace,
  machine: 'm-0',
  grant: 'none',
  origin: 'none',
  author
}
const channel = {via: 'app'}
const agent = 'conn_a'
const byAgent = {kind: 'connection', id: agent, label: 'none'}

async function goalsWorld(t, options) {
  const w = await notesWorld(t, options)
  const {host, clock} = w
  const {view} = host
  const write = (entries, changes = []) =>
    host.parts.journal.transact(() => ({entries, changes, value: true}), {lane: 'owner', flush: true})
  const head = {epoch: 1, workspace, account, requester: actor(requester), run: null, step: null, operation: null}
  const plain = entry => ({...head, ...entry})

  // ---- the scripted run owner. What it knows of a run is in the journal, so a host that is opened again finds it.
  const starts = []
  let made = view.rows('goals').reduce((count, row) => count + view.runsAbout('goal', row.id).length, 0)
  const found = key => {
    for (const row of view.rows('goals'))
      for (const run of view.runsAbout('goal', row.id)) {
        const {operation, chat} = view.run(run)
        if (view.operation(operation).keySha === key) return {run, operation, chat}
      }
    return null
  }
  const answer = (ids, more = {}) => ({state: 'running', problem: null, error: false, ids, ...more})
  const contract = {
    async inspect({input}) {
      const ids = found(input.key)
      return ids ? answer(ids) : refusal('not_found')
    },
    async start(call) {
      starts.push(call)
      const {action, input, key, about} = call.input
      const repeat = found(key)
      if (repeat) return answer(repeat, {repeated: true})
      const row = view.row('goals', about.id)
      if (!row || row.body.status !== 'active' || holdOf(view, row) !== null) return refusal('not_found')
      const left = leftOf(view, row)
      if (left && Object.values(left).includes(0)) return refusal('budget_reached')
      const n = ++made
      const ids = {run: 'run_' + n, operation: 'op_run_' + n, chat: input.chat ?? 'chat_new_' + n}
      const at = {...head, run: ids.run, operation: ids.operation}
      await write([
        runOpened({...at, chat: ids.chat, about, kind: 'turn'}),
        reserved({...at, step: 0, action, keySha: key})
      ])
      return answer(ids)
    }
  }
  const goalHost = {view, workspace: host.workspace, contract}

  // ---- what a test does to the rows and to a run
  let operations = 0
  const keep = (action, input, base = null, by = requester) =>
    host.workspace.keep({
      account,
      self: 'mac',
      command: {operation: 'op_test_' + ++operations, requester: by, account, action, input, base, at: clock.now()}
    })
  const goal = async (fields = {}) => {
    const kept = await keep('goals.change', {op: 'create', brief: 'Tidy the notes', ...fields})
    assert.equal(kept.ok, true)
    return kept.id
  }
  const row = id => view.row('goals', id)
  const start = (id, resume = false) => startGoal({host: goalHost, channel, requester, goal: id, resume, clock})
  // One settled call with 5 tokens in and 3 out, and one receipt.
  const works = async (ids, n) => {
    const at = {...head, run: ids.run, operation: ids.operation}
    const proof = receipt({id: 'rcpt_' + n, run: ids.run, operation: ids.operation, requester: head.requester})
    await write([
      callIntended({...at, call: 'call_' + n}),
      callSettled({...at, call: 'call_' + n, usage: usage()}),
      intended({...at, receiptId: proof.id}),
      settledEffect({...at, receipt: proof})
    ])
    return proof
  }
  const ends = (ids, to) => write([stateEntry('run', 'running', to, {...head, run: ids.run, operation: ids.operation})])
  // STOP: the row, then the run.
  const stop = async (id, ids) => {
    assert.equal((await keep('goals.change', {goal: id, op: 'stop'}, row(id).revision)).ok, true)
    if (ids) await ends(ids, 'stopped')
  }
  return {...w, view, write, plain, starts, keep, goal, row, start, works, ends, stop, goalHost}
}

test('stop in the middle, resume: attempt 2 in the same chat, budget less what was spent, evidence of both attempts', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal({budget: {calls: 10, input: 1000, output: null}, evidence: 'A list of what moved'})
  const first = await w.start(id)
  const one = await w.works(first.ids, 1)
  await w.stop(id, first.ids)
  assert.deepEqual(stateOf(w.view, id).left, {calls: 9, input: 995, output: null})

  const second = await w.start(id, true)
  const two = await w.works(second.ids, 2)
  const {body} = w.row(id)
  assert.deepEqual([body.status, body.attempt], ['active', 2])
  assert.notEqual(second.ids.run, first.ids.run)
  assert.deepEqual([first.ids.chat, second.ids.chat], [body.chat, body.chat])
  assert.deepEqual(
    w.starts.map(call => call.input.key),
    [goalKey(id, 1), goalKey(id, 2)]
  )
  const [, again] = w.starts
  assert.deepEqual(again.input.about, {kind: 'goal', id})
  assert.equal(again.input.action, 'luma.ask')
  assert.equal(again.input.input.text, 'Tidy the notes\n\nA list of what moved')

  const state = stateOf(w.view, id)
  const took = {calls: 1, input: 5, output: 3}
  assert.deepEqual(state.attempts, [
    {attempt: 1, operation: first.ids.operation, state: 'stopped', spent: took, evidence: [one]},
    {attempt: 2, operation: second.ids.operation, state: 'running', spent: took, evidence: [two]}
  ])
  assert.deepEqual(
    [state.status, state.run, state.left, state.hold],
    ['active', second.ids.run, {calls: 8, input: 990, output: null}, null]
  )
})

test('nothing left: budget_reached and no run', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal({budget: {calls: 1, input: null, output: null}})
  const first = await w.start(id)
  await w.works(first.ids, 1)
  await w.stop(id, first.ids)
  const before = w.row(id)

  const answer = await w.start(id, true)
  assert.deepEqual([answer.problem, answer.ids.run], ['budget_reached', null])
  assert.equal(w.starts.length, 1)
  assert.deepEqual(w.view.runsAbout('goal', id), [first.ids.run])
  assert.deepEqual(w.row(id), before)
})

test('the start sent twice, and once more after a restart: one run', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal()
  const first = await w.start(id)
  const second = await w.start(id)
  assert.equal(second.ids.run, first.ids.run)

  await w.close()
  const later = await goalsWorld(t, {dir: w.dir, at: w.clock.now() + 60000})
  const third = await later.start(id)
  assert.equal(third.ids.run, first.ids.run)
  assert.deepEqual(later.view.runsAbout('goal', id), [first.ids.run])
  // One write of the start: the create and the start are the two revisions.
  assert.deepEqual([later.row(id).revision, later.row(id).body.attempt], [2, 1])
  assert.equal(later.view.rows('edits').length, 2)
})

test('a goal that ended is shown as ready to accept with its receipts, and is accepted by a person alone', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal()
  const first = await w.start(id)
  const proof = await w.works(first.ids, 1)
  await w.ends(first.ids, 'done')

  // The run is done and proves something, and the goal waits: nothing of Luma accepts it.
  const state = stateOf(w.view, id)
  assert.deepEqual([state.status, state.run, state.attempts.length], ['active', first.ids.run, 1])
  assert.deepEqual([state.attempts[0].state, state.attempts[0].evidence], ['done', [proof]])
  // No connection and no model is offered the action that accepts.
  const {exposure, door} = registry.action('goals.change')
  assert.deepEqual(
    [exposure.agent, exposure.models, door],
    ['person', 'none', {local: 'no', paired: 'no', hosted: 'no'}]
  )
  assert.equal((await w.keep('goals.change', {goal: id, op: 'accept'}, w.row(id).revision)).ok, true)
  assert.equal(stateOf(w.view, id).status, 'accepted')
  // An accepted goal starts nothing more.
  assert.equal((await w.start(id, true)).problem, 'invalid_input')
  assert.equal(w.starts.length, 1)
})

// A goal that the connection started and a schedule whose current revision it drafted, as rows of the test.
async function connected(w, {drafter = byAgent} = {}) {
  const record = connection({id: agent, account, approved: {by: account, at: w.clock.now(), surface: 'app'}})
  await w.write([w.plain({type: 'connection', record})])
  const origin = {connection: agent, grant: 2}
  const reviewed = {by: requester, at: w.clock.now(), line: 'first', holds: [], automation: null}
  const of = (kind, id, body, more = {}) =>
    item(id, {kind, title: 'Made by the test', body, account, workspace, author, ...more})
  const goal = {
    requester: {kind: 'connection', id: agent, account, machine: 'm-0', grant: 2, origin},
    automation: null,
    brief: 'Sort the inbox',
    evidence: null,
    references: [],
    machine: 'mac',
    pin: null,
    budget: null,
    deadline: null,
    chat: 'chat_goal',
    attempt: 1,
    status: 'active',
    reason: null,
    reviewed,
    classic: null,
    was: null,
    removed: null
  }
  const schedule = {
    requester: actor(requester),
    automation: null,
    timing: {cadence: 'interval', firstAt: '2030-01-01T00:00:00.000Z', timeZone: 'UTC', minutes: 60},
    missed: 'latest',
    overlap: 'skip',
    template: {action: 'classic', today: {}},
    status: 'active',
    reason: null,
    consent: null,
    reviewed,
    ceiling: null,
    exact: null,
    was: null,
    removed: null
  }
  await w.write(
    [],
    [
      {table: 'goals', id: 'goal_agent', value: of('goal', 'goal_agent', goal)},
      {table: 'schedules', id: 'sched_agent', value: of('schedule', 'sched_agent', schedule, {draftedBy: drafter})}
    ]
  )
  w.clock.advance(1000)
  return record
}
const before = {operations: [], waiting: []}
const report = w => reportOf({before, after: w.view, connection: agent, answer: null})

test('Disconnect and Pause: the report lists the active goals the connection started (a row made by the test, because no connection can start a goal yet) and the schedules whose current revision it drafted, and none of them starts until a review (disconnect-pauses-what-it-scheduled)', async t => {
  for (const change of [
    {base: 'ended', word: 'connection_ended'},
    {holds: [{kind: 'pause', by: 'owner', at: 0}], word: 'connection_paused'}
  ]) {
    const w = await goalsWorld(t)
    const record = await connected(w)
    assert.deepEqual([report(w).goals, report(w).schedules], [[], []])

    const {word, ...fields} = change
    await w.write([w.plain({type: 'connection', record: {...record, ...fields}})])
    assert.deepEqual([report(w).goals, report(w).schedules], [['goal_agent'], ['sched_agent']])
    assert.equal(holdOf(w.view, w.view.row('schedules', 'sched_agent')), word)
    assert.equal(stateOf(w.view, 'goal_agent').hold, word)
    assert.equal((await w.start('goal_agent')).problem, 'stale_revision')
    assert.equal(w.starts.length, 0)

    // The owner looks at each, and from then on they go.
    await w.clock.advance(1000)
    for (const [action, name, id] of [
      ['goals.change', 'goal', 'goal_agent'],
      ['schedules.change', 'schedule', 'sched_agent']
    ])
      assert.equal((await w.keep(action, {[name]: id, op: 'review', hold: word}, 1)).ok, true)
    assert.equal(holdOf(w.view, w.view.row('schedules', 'sched_agent')), null)
    assert.equal((await w.start('goal_agent')).ids.run, 'run_1')
    assert.deepEqual([report(w).goals, report(w).schedules], [[], []])
  }
})

test('a machine is removed: its goals are held and say why', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal({machine: 'desk-1'})
  await w.clock.advance(1000)
  await w.write([w.plain({type: 'setting', name: 'machine_removed.desk-1', value: {at: w.clock.now()}})])

  assert.equal(stateOf(w.view, id).hold, 'machine_removed')
  assert.equal((await w.start(id)).problem, 'stale_revision')
  assert.deepEqual([w.row(id).body.status, w.starts.length], ['planned', 0])
})

test('a schedule of another drafter goes on', async t => {
  const w = await goalsWorld(t)
  const record = await connected(w, {drafter: {kind: 'connection', id: 'conn_b', label: 'none'}})
  await w.write([w.plain({type: 'connection', record: {...record, base: 'ended'}})])

  assert.deepEqual(report(w).schedules, [])
  assert.equal(holdOf(w.view, w.view.row('schedules', 'sched_agent')), null)
})

test('a stop after resume was written and before its run began: the next Resume starts that same attempt, and attempt does not rise again', async t => {
  const w = await goalsWorld(t)
  const id = await w.goal()
  const first = await w.start(id)
  await w.stop(id, first.ids)
  // The host stops between the write and the start.
  const {start} = w.goalHost.contract
  w.goalHost.contract.start = () => Promise.reject(new Error('coordinator_offline'))
  await assert.rejects(w.start(id, true), /coordinator_offline/)
  assert.deepEqual([w.row(id).body.attempt, w.row(id).revision], [2, 4])
  w.goalHost.contract.start = start

  const second = await w.start(id, true)
  assert.deepEqual([w.row(id).body.attempt, w.row(id).revision], [2, 4])
  assert.equal(w.starts.at(-1).input.key, goalKey(id, 2))
  assert.deepEqual(w.view.runsAbout('goal', id), [first.ids.run, second.ids.run])
  // That attempt has its run now, so one more Resume beside it is refused and nothing rises.
  assert.equal((await w.start(id, true)).problem, 'limit_reached')
  assert.equal(w.row(id).body.attempt, 2)
})
