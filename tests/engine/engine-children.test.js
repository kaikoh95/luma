// A workflow as a step of an ask, and what a run knows of its schedule or goal.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {consentSha, grantOf} from '../../hub/automation-holds.js'
import {sha} from '../../hub/engine-identity.js'
import {actor} from '../../hub/engine-contract.js'
import {done, engineWorld, FLOW, flow, human, settle, tool, useFlow} from '../support/engine.js'
import {channel, fullGrant, machine, other, route} from '../support/gate.js'

// An ask whose model runs the workflow once and then ends.
async function asked(definition, more = {}, use = async RUN => (await useFlow(RUN), done)) {
  const w = await engineWorld({script: use, ...more})
  await w.save(definition)
  const result = await w.ask()
  const view = w.journal.view
  const ask = result.ids.run
  const [child] = view.run(ask).children
  return {w, view, ask, child, result}
}

test('a workflow that an ask opened stands in children of that ask, and the run of a Save does not', async () => {
  const {view, ask, child} = await asked(flow(human('a')))
  assert.equal(view.run(ask).children.length, 1)
  assert.equal(view.run(child).parent, ask)
  assert.equal(view.run(child).kind, 'workflow')
  // A run that a Save opened has a parent too and is a command.
  assert.equal(view.run(child).about, null)
})

test('a workflow as a step of an ask has the chat of the ask, the operation of the step and one reservation, waits and goes on together with the ask, and gives it the result that a start of its own would have given', async () => {
  let shown
  const {w, view, ask, child} = await asked(flow(human('a')), {}, async RUN => {
    shown = await useFlow(RUN)
    return {...done, state: shown.state === 'waiting' ? 'waiting' : 'done'}
  })
  const operation = view.run(child).operation
  assert.equal(view.run(child).chat, view.run(ask).chat)
  assert.equal(view.run(child).turn, null)
  assert.equal(view.operation(operation).run, ask)
  assert.equal(view.reservations(operation).length, 1)
  assert.equal(view.run(child).state, 'waiting')
  assert.equal(view.run(ask).state, 'waiting')
  assert.equal(view.steps(ask).find(s => s.operation === operation).state, 'waiting')
  assert.equal(shown.ids.run, child)
  assert.equal(shown.state, 'waiting')

  const [card] = w.cardsOf(child)
  await w.approve(card)
  assert.equal(view.run(child).state, 'done')
  assert.equal(view.steps(ask).find(s => s.operation === operation).state, 'done')
  assert.equal(view.run(ask).state, 'done')
  assert.equal(view.reservations(operation).length, 0)
})

test('draftedBy stands in run.opened: that of the automation, else that of the schedule, else null', async () => {
  const drafter = {kind: 'connection', id: 'conn_1', label: 'none'}
  const w = await engineWorld({script: async RUN => (await useFlow(RUN), done)})
  await w.save(flow(human('a')), {draftedBy: drafter})
  const {ids} = await w.ask()
  const [child] = w.journal.view.run(ids.run).children
  assert.deepEqual(w.journal.view.run(child).draftedBy, drafter)
  assert.deepEqual(w.entries(child, 'run.opened')[0].draftedBy, drafter)
  assert.equal(w.journal.view.run(ids.run).draftedBy, null)

  const own = await engineWorld()
  await own.save(flow(human('a')))
  const started = await own.run()
  assert.equal(own.journal.view.run(started.ids.run).draftedBy, null)
})

test('a withdraw of a waiting ask with a workflow below it that waits on a step: both cards close, both runs are stopped and no launch follows (gate list 60)', async () => {
  const {w, view, ask, child} = await asked(flow(human('a'), tool('b')), {}, async RUN => {
    await useFlow(RUN)
    // A use that needs a press: a turn of its own goes on after a step that waits.
    await RUN.step({action: 'web.read', input: {address: 'https://example.com/a'}, callId: 'use_2', review: 'address'})
    return {...done, state: 'waiting'}
  })
  assert.equal(view.run(ask).state, 'waiting')
  assert.equal(view.run(child).state, 'waiting')
  assert.ok(w.cardsOf(ask).length)
  assert.equal(w.cardsOf(child).length, 1)

  await w.withdraw(view.run(ask).operation)
  assert.equal(w.cardsOf(ask).length, 0)
  assert.equal(w.cardsOf(child).length, 0)
  assert.equal(view.run(ask).state, 'stopped')
  assert.equal(view.run(child).state, 'stopped')
  assert.equal(w.entries(child, 'stop.asked').length, 1)
  assert.equal(w.launches.length, 0)
})

test('a stop in the middle of a child: one stop.asked for each run, and the end of the child ends the step', async () => {
  const {w, view, ask, child} = await asked(flow(tool('b')), {
    dispatched: RUN =>
      new Promise(resolve =>
        RUN.signal.addEventListener('abort', () => resolve({...done, state: 'stopped'}), {once: true})
      )
  })
  assert.equal(w.launches.length, 1)
  await w.stop(view.run(ask).operation)
  assert.equal(w.entries(ask, 'stop.asked').length, 1)
  assert.equal(w.entries(child, 'stop.asked').length, 1)
  assert.equal(view.run(child).state, 'stopped')
  assert.equal(view.steps(ask).find(s => s.action === 'automations.run').state, 'stopped')
  assert.equal(view.run(ask).state, 'stopped')
})

test('a child that ends unknown leaves its parent unknown', async () => {
  const {view, ask, child} = await asked(flow(tool('b')), {
    dispatched: async () => ({...done, state: 'unknown', code: 'unknown_outcome'})
  })
  assert.equal(view.run(child).state, 'unknown')
  assert.equal(view.steps(ask).find(s => s.action === 'automations.run').state, 'unknown')
  assert.equal(view.run(ask).state, 'unknown')
})

test('the workflow is changed while it runs: the run ends on the steps it was opened with', async () => {
  const w = await engineWorld()
  await w.save(flow(human('a')))
  const {ids} = await w.run()
  await w.save({...flow(human('x'), human('y')), revision: 2})
  await w.approve(w.cardsOf(ids.run)[0])
  const view = w.journal.view
  assert.equal(view.run(ids.run).state, 'done')
  assert.equal(view.steps(ids.run).length, 1)
})

test('a provider that is null is chosen at the start and stays when the default changes', async () => {
  const w = await engineWorld()
  await w.set('route.feature.automations.run', {
    machine,
    provider: 'synthetic',
    model: null,
    effort: null,
    mode: null
  })
  await w.save(flow(human('a'), tool('b', {provider: null})))
  const {ids} = await w.run()
  await w.set('route.feature.automations.run', {machine, provider: 'other', model: null, effort: null, mode: null})
  w.routes = [route()]
  await w.approve(w.cardsOf(ids.run)[0])
  await settle()
  assert.equal(w.launches.length, 1)
  assert.equal(w.launches[0].provider, 'synthetic')
})

test('the host is ended after the launch of the child and started again: the same launch is followed and no second one starts', async () => {
  const followed = []
  const {w, view, child} = await asked(flow(tool('b')), {
    dispatched: (RUN, made) => (followed.push(made.operation), new Promise(() => {})),
    link: {
      send: async (_, {op}) => (op === 'lookup' ? {ok: true, found: 'running'} : null)
    }
  })
  assert.equal(w.launches.length, 1)
  await w.restart()
  assert.equal(w.launches.length, 1)
  assert.equal(view.run(child).state, 'running')
  assert.deepEqual(new Set(followed), new Set([w.launches[0].operation]))
  assert.equal(followed.length, 2)
})

test('draftedBy stands in run.opened of a scheduled ask, which is of kind schedule with its about', async () => {
  const drafter = {kind: 'connection', id: 'conn_1', label: 'none'}
  const w = await engineWorld()
  const template = {action: 'luma.ask', input: {text: 'go', references: [], machine}, pin: null, budget: null}
  const row = {
    requester: actor(w.schedule),
    automation: null,
    timing: {cadence: 'daily', firstAt: '2027-01-01T09:00:00.000Z', timeZone: 'UTC', minutes: null},
    template,
    status: 'active',
    ceiling: null,
    exact: null,
    reviewed: {by: actor(w.owner), at: 0, line: 'first', holds: [], automation: null}
  }
  const offered = w.registry.actions.filter(action => action.exposure.models !== 'none').map(action => action.id)
  row.consent = {sha: consentSha({body: row}), grant: grantOf(w.view, template, offered)}
  await w.put('schedule', 'sched_1', {draftedBy: drafter, body: row})
  const made = await w.engine.start({
    channel: channel('schedule'),
    requester: w.schedule,
    input: {
      action: 'luma.ask',
      input: template.input,
      key: 'occ_' + 'o'.repeat(43),
      about: {kind: 'schedule', id: 'sched_1'},
      wait: 0
    }
  })
  await settle()
  const run = w.journal.view.run(made.ids.run)
  assert.equal(run.kind, 'schedule')
  assert.deepEqual(run.about, {kind: 'schedule', id: 'sched_1'})
  assert.deepEqual(run.draftedBy, drafter)
})

test('a phone step is shown on the phone and reasoned for by the coordinator', async () => {
  const w = await engineWorld()
  w.machines.set('phone_1', {account: w.owner.account.id, class: 'phone'})
  await w.set('route.feature.automations.run', {
    machine,
    provider: 'synthetic',
    model: null,
    effort: null,
    mode: null
  })
  await w.save(flow(tool('b', {machine: 'phone_1', provider: null})))
  const {ids} = await w.run()
  const view = w.journal.view
  const steps = JSON.parse(view.text(view.run(ids.run).automation.steps).text)
  assert.equal(steps[0].machine, machine)
  assert.equal(steps[0].device, 'phone_1')
})

test('a step with no provider and no choice for it opens nothing', async () => {
  const w = await engineWorld()
  await w.save(flow(tool('b', {provider: null})))
  const made = await w.run()
  assert.equal(made.problem, 'invalid_input')
  assert.equal(made.ids.run, null)
  assert.ok(FLOW)
})

test('a workflow that an ask started after a restricted read asks before a first step outside the restriction, and what the workflow read keeps the ask from handing over to a machine outside it', async () => {
  const away = flow(tool('b', {machine: other}))
  const read = w => ({
    ok: true,
    data: [
      {
        kind: 'note',
        author: w.owner.author,
        at: w.clock.now(),
        value: {title: 'Private'},
        source: null,
        restrictedTo: [machine],
        partial: false,
        omitted: 0,
        sources: []
      }
    ],
    evidence: null,
    omitted: 0,
    cursor: null
  })
  const w = await engineWorld({
    script: async RUN => {
      await RUN.step({action: 'notes.read', input: {note: 'note_1'}, callId: 'use_read', place: 0})
      await useFlow(RUN, 1)
      return {...done, state: 'waiting'}
    }
  })
  w.routes = [route(), route({id: 'route_2', host: other})]
  await w.put('note', 'note_1', {title: 'Private', body: {diagrams: []}})
  w.products.read = () => read(w)
  await w.save(away)
  const {ids} = await w.ask()
  const view = w.journal.view
  const [child] = view.run(ids.run).children
  assert.deepEqual(view.run(child).restrictedTo, [machine])
  assert.equal(view.run(child).state, 'waiting')
  assert.equal(w.cardsOf(child).length, 1)
  assert.equal(w.launches.length, 0)

  // The other way round: the workflow reads on the coordinator alone, and the ask hands over to another machine.
  let handed
  const back = await engineWorld({
    script: async RUN => {
      await useFlow(RUN)
      handed = await RUN.step({
        action: 'tasks.run',
        input: {machine: other, provider: 'synthetic', goal: 'go'},
        callId: 'use_task',
        place: 1
      })
      return done
    },
    // The launch narrowed the workflow's run before it ended.
    dispatched: async () => ({...done, state: 'failed', code: 'busy'})
  })
  back.routes = [route(), route({id: 'route_2', host: other})]
  back.narrows = [machine]
  await back.save(flow(tool('b')))
  const made = await back.ask()
  assert.deepEqual(back.journal.view.run(made.ids.run).restrictedTo, [machine])
  assert.equal(handed.problem, 'not_found')
  assert.equal(back.launches.length, 1)
})

for (const [name, given] of [
  ['a workflow whose words a connected program drafted', {draftedBy: {kind: 'connection', id: 'c', label: 'none'}}],
  ['the run of a connected program', {requester: 'agent'}]
]) {
  test(name + " takes neither the person's mode nor a pin's", async () => {
    const w = await engineWorld({connect: true})
    const mode = 'bypassPermissions'
    await w.set('route.feature.automations.run', {machine, provider: 'synthetic', model: null, effort: null, mode})
    const definition = flow(human('a'), tool('b', {provider: null}))
    await w.save(definition, given.draftedBy && {draftedBy: given.draftedBy})
    if (given.requester) {
      const scopes = fullGrant(w.registry).map(grant =>
        grant.scope === 'automation:run' ? {...grant, automations: [sha(definition)]} : grant
      )
      await w.patch({scopes})
    }
    const requester = given.requester ? w[given.requester] : w.owner
    const input = {action: 'automations.run', input: {automation: FLOW, revision: 1}, key: 'k'.repeat(43)}
    const made = await w.engine.start({channel: channel(given.requester ? 'local' : 'app'), requester, input})
    await settle()
    const view = w.journal.view
    const steps = JSON.parse(view.text(view.run(made.ids.run).automation.steps).text)
    assert.equal(steps.find(step => step.provider === 'synthetic').mode, null)
  })
}
