// Who wrote each step, through the real automations part: its command, its precheck, the gate and a run.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWorld, ids, machineList, row} from '../support/world.js'
import {automationsKind} from '../../hub/products-automations.js'
import {definitionOf} from '../../hub/workflow-definition.js'

const FULL = 'bypassPermissions'
const phone = 'a11ce000-0000-4000-8000-0000000000ff'
const node = (id, kind, y, more = {}) => ({id, kind, x: 0, y, text: '', ...more})
const drawn = (texts, {machineId = ids.desk, permission} = {}) => {
  const nodes = [
    node('a', 'human', 0),
    node('b', 'luma', 1),
    node('m', 'machine', 2, {text: 'There', machineId}),
    ...texts.map((text, i) =>
      node('s' + i, 'phase', 3 + i, {text, choice: {id: 'claude', ...(permission && {permission})}})
    ),
    node('z', 'result', 9)
  ]
  const path = nodes.map(one => one.id)
  return JSON.stringify({
    nodes,
    edges: path.slice(1).map((to, i) => ({id: 'e' + i, from: path[i], to, label: ''}))
  })
}
const says = {events: [{type: 'report', text: 'done', outcome: 'reported', files: []}]}

async function open(t, {rows = {}, review = false} = {}) {
  const [hub, desk] = machineList()
  const claude = {
    ...desk.providers[0],
    holds: ['reasoning-only', 'machine-run'],
    permissions: ['default', 'plan', 'auto', FULL]
  }
  // A model's turn that makes one call: what the next test says.
  const turn = {use: null}
  const world = await createWorld({
    machines: [
      {...hub, providers: [...hub.providers, {...claude, id: 'route-hub', host: ids.coordinator}]},
      {...desk, providers: [claude]},
      {id: phone, name: 'Phone', account: ids.account, class: 'phone', providers: []}
    ],
    rows,
    kinds: clock => [automationsKind({clock, offered: []})],
    lines: Array.from({length: 8}, () => ({text: 'x'})),
    parts: {
      turns: real => ({
        ...real,
        run: async RUN => {
          // review: what RUN.step is told where the turn read text from outside.
          await RUN.step({...turn.use, callId: 'call_' + RUN.id, place: 0, ...(review && {review})})
          return {state: 'done', code: null, reply: null, entries: [], changes: []}
        }
      })
    }
  })
  t.after(() => world.close())
  world.machines.script(...Array.from({length: 12}, () => says))
  const full = async (mode, machine = ids.desk) => {
    const head = {epoch: 1, workspace: ids.workspace, account: ids.account, run: null, step: null, operation: null}
    const requester = {
      kind: 'coordinator',
      id: ids.coordinator,
      account: ids.account,
      machine: ids.coordinator,
      grant: 'none',
      origin: 'none'
    }
    const value = {model: null, effort: null, modes: {default: mode}, confirmed: true}
    await world.parts.journal.transact(
      () => ({
        entries: [{...head, requester, type: 'setting', name: `providers.program.${machine}.claude`, value}],
        changes: []
      }),
      {flush: true, lane: 'owner'}
    )
  }
  const flow = name => world.view.rows('automations').find(one => one.title === name)
  const model = async input => {
    turn.use = {action: 'workflows.save', input}
    return world.ask('Do it', {chat: ids.chat})
  }
  const run = async name => {
    const before = world.machines.launches.length
    const result = await world.done(
      world.start('automations.run', {automation: flow(name).id, revision: flow(name).revision})
    )
    await world.settle()
    return {result, launches: world.machines.launches.slice(before)}
  }
  const writers = name => Object.values(flow(name).stepMarks).map(mark => mark.writer)
  return {world, full, model, run, flow, writers}
}
const modes = launches => launches.map(one => one.launch.mode)

test('a model’s workflow takes the owner’s mode, and an owner’s edit of one step leaves the others', async t => {
  const {world, full, model, run, flow, writers} = await open(t)
  await full('plan')
  assert.equal((await model({name: 'M', drawn: drawn(['one', 'two', 'three'])})).state, 'done')
  assert.deepEqual(writers('M'), ['luma', 'luma', 'luma'])
  const first = await run('M')
  assert.equal(first.result.state, 'reported')
  assert.deepEqual(modes(first.launches), ['plan', 'plan', 'plan'])

  // Saved on Plan, and full later: the owner starts it, so their mode holds for these steps too.
  await full(FULL)
  assert.deepEqual(modes((await run('M')).launches), [FULL, FULL, FULL])

  const edit = {automation: flow('M').id, drawn: drawn(['one!', 'two', 'three'])}
  await world.done(world.start('workflows.save', edit, {base: 1}))
  assert.deepEqual(writers('M'), ['owner', 'luma', 'luma'])
  assert.deepEqual(modes((await run('M')).launches), [FULL, FULL, FULL])
})

test('full saved in a turn of full runs with no card, also for a step on a phone', async t => {
  const {full, model, run, flow} = await open(t)
  await full(FULL)
  await full(FULL, ids.coordinator)
  for (const [name, input] of [
    ['Named', {drawn: drawn(['one'], {permission: FULL})}],
    ['Phone', {drawn: drawn(['one'], {machineId: phone})}]
  ]) {
    assert.equal((await model({name, ...input})).state, 'done', name)
    assert.deepEqual(flow(name).stepMarks.s0, {writer: 'luma', full: true}, name)
    const done = await run(name)
    assert.equal(done.result.state, 'reported', name)
    assert.deepEqual(modes(done.launches), [FULL], name)
  }
})

test('a step that names full without the allowance asks at the start, and the yes allows it', async t => {
  const made = definitionOf({
    id: 'f1000000-0000-4000-8000-000000000007',
    revision: 1,
    name: 'Theirs',
    mode: 'drawn',
    prompt: '',
    drawn: JSON.parse(drawn(['Tidy.'], {permission: FULL}))
  })
  const theirs = {
    ...row('automation', made.body.id, 'Theirs', {...made.body}),
    draftedBy: {kind: 'connection', id: 'conn_agent', label: 'agent'}
  }
  const {world, run, flow} = await open(t, {rows: {automations: [theirs]}})
  const asked = await run('Theirs')
  assert.equal(asked.result.state, 'waiting')
  assert.equal(asked.launches.length, 0)
  await world.answer(asked.result)
  await world.settle()
  assert.deepEqual(modes(world.machines.launches), [FULL])
  assert.deepEqual(flow('Theirs').stepMarks.s0, {writer: 'connection:conn_agent', full: true})
  assert.equal((await run('Theirs')).result.state, 'reported')
})

test('a turn that read outside text saves with a card that says full, and only its yes allows full', async t => {
  const {world, full, model, flow} = await open(t, {review: true})
  await full(FULL)
  const asked = await model({name: 'Read', drawn: drawn(['one'])})
  assert.equal(asked.state, 'waiting')
  const card = world.view.waiting({run: asked.ids.run})[0]
  assert.equal(JSON.parse(world.view.text(card.card).text).mode, FULL)
  await world.answer(card.id)
  await world.settle()
  assert.deepEqual(flow('Read').stepMarks.s0, {writer: 'luma', full: true})
})

test('the owner’s own change of the words for all steps leaves their writers', async t => {
  const {world, full, model, flow, writers} = await open(t)
  await full('plan')
  await model({name: 'M', drawn: drawn(['one', 'two'])})
  await world.done(world.start('workflows.save', {automation: flow('M').id, prompt: 'Be brief.'}, {base: 1}))
  assert.equal(flow('M').body.shared, 'Be brief.')
  assert.deepEqual(writers('M'), ['luma', 'luma'])
})

test('a row from before the marks that a model drafted takes the owner’s mode', async t => {
  const made = definitionOf({
    id: 'f1000000-0000-4000-8000-000000000006',
    revision: 1,
    name: 'Old',
    mode: 'drawn',
    prompt: '',
    drawn: JSON.parse(drawn(['Tidy.']))
  })
  const old = {
    ...row('automation', made.body.id, 'Old', {...made.body}),
    draftedBy: {kind: 'luma', id: 'luma', label: 'none'}
  }
  const {full, run} = await open(t, {rows: {automations: [old]}})
  await full(FULL)
  assert.deepEqual(modes((await run('Old')).launches), [FULL])
})
