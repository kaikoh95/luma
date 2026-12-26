// The doors of Universes: each list holds what is in the one that is asked for, a member is told none and may name
// none, a move keeps the ID and waits for what runs, and a schedule of a deleted Universe does not start.
import assert from 'node:assert/strict'
import test from 'node:test'
import {automationDoors} from '../../hub/automations-door.js'
import {createHistory} from '../../hub/chat-history.js'
import {chatDoors} from '../../hub/chat-doors.js'
import {startGoal} from '../../hub/goal-runs.js'
import {notesDoors} from '../../hub/notes-door.js'
import {doorEntries} from '../../hub/references.js'
import {universeDoors, universesAttach} from '../../hub/universe-doors.js'
import {projectGraph} from '../../hub/universe-rows.js'
import {sha} from '../../hub/engine-identity.js'
import {createIndex} from '../../hub/universe-index.js'
import * as vault from '../../web/workspace-crypto.js'
import {account, graphWorld, hour, iso, workspace} from '../support/graph-world.js'

const first = '11111111-1111-4111-8111-000000000001'
const work = '11111111-1111-4111-8111-000000000002'
const refusedWith = code => error => error.code === code

async function world(t) {
  const w = await graphWorld(t, {lines: Array(6).fill({events: [{type: 'report', text: 'Done', outcome: 'reported'}]})})
  const {rows} = projectGraph({
    graph: {id: first, entries: [], universes: [{id: work, name: 'Work', entries: []}]},
    version: '1',
    origin: 'local',
    scope: 'luma-local:' + first,
    account,
    workspace,
    machine: w.host.machine,
    was: () => null,
    credential: () => false,
    digest: sha
  })
  const put = changes => w.host.parts.journal.transact(() => ({entries: [], changes, value: null}), {lane: 'owner'})
  await put(rows.map(row => ({table: 'universes', id: row.id, value: row})))
  const source = {state: () => 'none', until: () => null, read: async () => null}
  const beside = await universesAttach({
    host: w.host,
    made: {dir: null, hub: {device: () => ({name: 'Studio Mac'})}},
    channelOf: () => ({account: {id: account}, workspace}),
    clock: w.clock,
    sources: {local: {...source, state: () => 'closed'}, linked: source}
  })
  t.after(() => beside.close())
  const history = createHistory({local: null, machine: w.host.machine, cards: {}})
  const doors = {
    ...notesDoors,
    ...doorEntries(),
    ...automationDoors,
    ...universeDoors({history, index: createIndex()}),
    ...chatDoors({history, sources: null, local: {has: () => false, away: () => false}, queue: () => null})
  }
  const {channel, requester} = w.owner
  const given = (input, who = requester, via = channel.via) => ({
    view: w.view,
    host: w.host,
    products: w.products,
    channel: who === requester ? {...channel, via} : {...channel, account: who.account},
    requester: who,
    store: {workspace: w.host.workspace},
    input,
    signal: new AbortController().signal
  })
  const ask = async (entry, input = {}, who, via) => doors[entry].run(given(input, who, via))
  // An entry of the way 'history' gives a write, which the door appends.
  const appended = async (entry, input) => {
    const {write} = await doors[entry].run(given(input))
    return w.host.parts.journal.transact(
      view => {
        const found = write(view)
        return {entries: [], changes: found.changes ?? [], value: found}
      },
      {lane: 'owner'}
    )
  }
  const keep = async (action, input, universe) => {
    const command = {
      operation: 'op_uni_' + sha([action, input, universe ?? '']).slice(7, 30),
      requester,
      account,
      action,
      input,
      base: null,
      at: w.clock.now(),
      offered: w.offered,
      ...(universe && {universe})
    }
    return w.host.workspace.keep({account, self: null, command})
  }
  const items = async (entry, input) => (await ask(entry, input)).items
  const spaces = async () => Object.fromEntries((await ask('knowledge.list')).items.map(item => [item.id, item]))
  return {w, put, ask, appended, keep, items, spaces, requester}
}

async function notes(u) {
  const pair = await vault.deviceKeys({extractable: true})
  await u.w.inApp('notes.enrol', {device: 'app-1', publicKey: pair.publicKey})
  const submit = (id, op, fields, base = null) =>
    u.w.inApp('notes.submit', {
      device: 'app-1',
      parts: null,
      edit: {
        operation: 'op_note_' + id + op + base,
        kind: 'note',
        id,
        base,
        change: {op, fields},
        on: base === null ? null : {universe: 'none'},
        line: 'first'
      }
    })
  assert.equal((await submit('note_home', 'create', {text: 'At home'})).ok, true)
  assert.equal((await submit('note_work', 'create', {text: 'At work', universe: work})).ok, true)
  return submit
}

test('each list holds one Universe with its totals, and a member is told none and may name none', async t => {
  const u = await world(t)
  const submit = await notes(u)
  assert.equal((await u.keep('goals.change', {op: 'create', brief: 'Home goal'})).ok, true)
  assert.equal((await u.keep('goals.change', {op: 'create', brief: 'Work goal'}, work)).ok, true)
  assert.equal((await u.keep('goals.change', {op: 'create', brief: 'Lost'}, 'nowhere')).code, 'invalid_input')

  const heads = async universe => u.ask('notes.heads', {...(universe && {universe}), device: 'app-1'})
  assert.deepEqual(
    (await heads(first)).items.map(item => [item.id, item.universe]),
    [['note_home', first]]
  )
  assert.equal((await heads(work)).total, 1)
  assert.equal((await heads()).total, 2)
  const goals = async universe =>
    (await u.items('workflows.goals', {universe})).map(item => [item.title, item.universe])
  assert.deepEqual(await goals(work), [['Work goal', work]])
  assert.deepEqual(await goals(first), [['Home goal', first]])

  const listed = await u.spaces()
  assert.deepEqual(
    [first, work].map(id => [listed[id].first, listed[id].default, listed[id].holds.notes, listed[id].holds.goals]),
    [
      [true, true, 1, 1],
      [false, false, 1, 1]
    ]
  )

  const found = await u.items('references.search', {query: 'at', kinds: ['note'], universe: work})
  assert.deepEqual(
    found.map(hit => [hit.reference.id, hit.here, hit.universe]),
    [
      ['note_work', true, 'Work'],
      ['note_home', false, u.w.view.row('universes', first).title]
    ]
  )

  // A move of a note is an edit like any other.
  assert.equal((await submit('note_home', 'edit', {universe: work}, 1)).ok, true)
  assert.equal((await heads(work)).total, 2)

  const member = {...u.requester, kind: 'web', account: {...u.requester.account, standing: 'member'}}
  for (const entry of ['workflows.goals', 'chats.list', 'notes.heads']) {
    await assert.rejects(u.ask(entry, {universe: work, device: 'app-1'}, member), refusedWith('invalid_input'), entry)
  }
  assert.equal(
    (await u.ask('workflows.goals', {}, member)).items.some(item => 'universe' in item),
    false
  )
})

test('a move keeps ID and links, is refused while a run waits, and a seen chat is no longer unseen', async t => {
  const u = await world(t)
  const started = await u.w.start('luma.ask', {text: 'Hello', references: [], chat: 'chat_1'}, {universe: work})
  await u.w.settle()
  const run = u.w.view.run(started.ids.run)
  assert.equal(run.universe, work)
  assert.equal(run.state, 'done')
  assert.deepEqual((await u.spaces())[work].now, {running: 0, waiting: 0, unseen: 1, chat: 'chat_1'})
  await u.appended('knowledge.seen', {chat: 'chat_1'})
  assert.deepEqual((await u.spaces())[work].now, {running: 0, waiting: 0, unseen: 0, chat: null})

  const move = input => u.ask('knowledge.move', input)
  assert.deepEqual(await move({kind: 'chat', id: 'chat_1', universe: first}), {ok: true, revision: null})
  assert.equal(JSON.parse(u.w.view.text('chatmark_chat_1').text).universe, 'none')
  assert.deepEqual(
    (await u.items('chats.list', {universe: first})).map(item => [item.id, item.universe]),
    [['chat_1', first]]
  )
  assert.equal((await u.ask('chats.list', {universe: work})).counts.total.open, 0)

  const goal = (await u.keep('goals.change', {op: 'create', brief: 'Move me'})).id
  assert.deepEqual(await move({kind: 'goal', id: goal, base: 7, universe: work}), {ok: false, code: 'stale_revision'})
  assert.deepEqual(await move({kind: 'goal', id: goal, base: 1, universe: work}), {ok: true, revision: 2})
  assert.equal(u.w.view.row('goals', goal).universe, work)
  assert.deepEqual(await move({kind: 'goal', id: 'none_there', base: 1, universe: work}), {
    ok: false,
    code: 'not_found'
  })
})

test('a schedule or goal of a deleted Universe does not start, is found under away, and runs after Restore', async t => {
  const u = await world(t)
  const timing = {
    cadence: 'interval',
    firstAt: iso(u.w.clock.now() + hour),
    timeZone: 'UTC',
    minutes: 60
  }
  const template = {action: 'luma.ask', input: {text: 'Water', references: [], machine: u.w.host.machine}}
  const schedule = (await u.keep('schedules.change', {op: 'create', name: 'Plants', timing, template}, work)).id
  const activate = {schedule, on: true}
  assert.equal(
    (
      await u.w.host.workspace.keep({
        account,
        self: null,
        command: {
          operation: 'op_uni_on',
          requester: u.requester,
          account,
          action: 'workflows.activate',
          input: activate,
          base: 1,
          at: u.w.clock.now(),
          offered: u.w.offered
        }
      })
    ).ok,
    true
  )
  const goal = (await u.keep('goals.change', {op: 'create', brief: 'Away goal'}, work)).id
  const space = u.w.view.row('universes', work)
  await u.put([{table: 'universes', id: work, value: null}])

  await u.w.advance(3 * hour)
  assert.deepEqual(u.w.view.runsAbout('schedule', schedule), [])
  assert.equal(u.w.view.text('timing_' + schedule) && JSON.parse(u.w.view.text('timing_' + schedule).text).last, null)
  const {channel, requester} = u.w.owner
  const start = await startGoal({host: u.w.host, channel, requester, goal, resume: false, clock: u.w.clock})
  assert.equal(start.problem, 'unsupported')
  const [listed] = await u.items('workflows.schedules', {universe: 'away'})
  assert.deepEqual([listed.id, listed.away, listed.next, listed.universe], [schedule, true, null, work])
  const gone = (await u.spaces()).away
  assert.deepEqual([gone.state, gone.holds.schedules, gone.holds.goals], ['away', 1, 1])

  await u.put([{table: 'universes', id: work, value: space}])
  await u.w.advance(2000)
  assert.equal(u.w.view.runsAbout('schedule', schedule).length, 1)
})

test('the question of a new chat answers with an ID or nothing, and only the owner asks it', async t => {
  const u = await world(t)
  await notes(u)
  const submit = (id, text) =>
    u.w.inApp('notes.submit', {
      device: 'app-1',
      parts: null,
      edit: {
        operation: 'op_fits_' + id,
        kind: 'note',
        id,
        base: null,
        change: {op: 'create', fields: {text, universe: work}},
        on: null,
        line: 'first'
      }
    })
  await submit('note_one', 'Kestrel\n\nThe kestrel nests by the barn')
  await submit('note_two', 'Barn owl\n\nThe owl shares the barn with the kestrel')
  const asked = {text: 'kestrel barn owl', universe: first}
  assert.deepEqual(await u.ask('knowledge.fits', asked), {universe: work})
  assert.deepEqual(await u.ask('knowledge.fits', {...asked, universe: work}), {universe: null})
  assert.deepEqual(await u.ask('knowledge.fits', {...asked, text: 'nothing like it'}), {universe: null})
  const member = {...u.requester, account: {...u.requester.account, standing: 'member'}}
  await assert.rejects(u.ask('knowledge.fits', asked, member), refusedWith('not_found'))
})

test('a workflow’s name is one of a kind within its Universe, and a move takes a free one', async t => {
  const u = await world(t)
  const save = universe => u.keep('workflows.save', {name: 'Weekly plan', prompt: 'Plan it.'}, universe)
  assert.equal((await save(first)).ok, true)
  const there = await save(work)
  assert.equal(there.ok, true)
  assert.equal((await u.keep('workflows.save', {name: 'weekly plan', prompt: 'Other.'}, work)).ok, false)
  const move = {kind: 'automation', id: there.id, base: 1, universe: first}
  assert.equal((await u.ask('knowledge.move', move)).ok, true)
  assert.equal(u.w.view.row('automations', there.id).title, 'Weekly plan (2)')
})

test('a schedule or goal whose workflow’s Universe is deleted does not start either', async t => {
  const u = await world(t)
  const flow = (await u.keep('workflows.save', {name: 'Water', prompt: 'Water.'}, work)).id
  const timing = {cadence: 'interval', firstAt: iso(u.w.clock.now() + hour), timeZone: 'UTC', minutes: 60}
  const template = {action: 'luma.ask', input: {text: 'Water', references: [], machine: u.w.host.machine}}
  const schedule = (await u.keep('schedules.change', {op: 'create', name: 'Plants', timing, template})).id
  const goal = (await u.keep('goals.change', {op: 'create', brief: 'Away goal'})).id
  const runs = (table, id) => {
    const row = u.w.view.row(table, id)
    return {table, id, value: {...row, body: {...row.body, automation: {id: flow, revision: 1}}}}
  }
  await u.put([runs('schedules', schedule), runs('goals', goal), {table: 'universes', id: work, value: null}])

  const {channel, requester} = u.w.owner
  const start = await startGoal({host: u.w.host, channel, requester, goal, resume: false, clock: u.w.clock})
  assert.equal(start.problem, 'unsupported')
  const [listed] = await u.items('workflows.schedules')
  assert.deepEqual([listed.away, listed.next], [true, null])
  const answer = await u.ask('workflows.now', {schedule, key: 'key-run-now'})
  assert.equal(answer.problem, 'unsupported')
})

test('the map of a Universe gives its entries without a withheld one, a source or a file', async t => {
  const u = await world(t)
  const {rows} = projectGraph({
    graph: {
      id: first,
      entries: [
        {id: 'owl', title: 'Owl', text: 'Barn owl', source: 'chat:c1', original: {id: 'f1', name: 'owl.pdf'}},
        {id: 'hid', title: 'Hidden', text: 'Not this'}
      ],
      edges: [{from: 'owl', to: 'hid', kind: 'arrow'}]
    },
    version: '2',
    origin: 'local',
    scope: 'luma-local:' + first,
    account,
    workspace,
    machine: u.w.host.machine,
    was: () => null,
    credential: () => false,
    digest: sha
  })
  const held = rows.map(row => ({table: 'universes', id: row.id, value: {...row, withheld: row.id === 'hid'}}))
  await u.w.host.parts.journal.transact(() => ({entries: [], changes: held, value: null}), {lane: 'owner'})
  const answer = await u.ask('knowledge.map', {universe: first}, undefined, 'portal')
  assert.deepEqual(Object.keys(answer), ['id', 'name', 'colour', 'entries', 'cursor'])
  assert.deepEqual(answer.entries, [
    {id: 'owl', title: 'Owl', text: 'Barn owl', type: 'Note', tags: [], themes: [], next: []}
  ])
  await assert.rejects(u.ask('knowledge.map', {universe: 'nowhere'}), refusedWith('not_found'))
})
