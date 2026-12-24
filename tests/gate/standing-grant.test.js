// Contract 5.25, standing grants through the engine: the shipped parts over the scripted world. A press falls away for
// exactly what the owner named, and the receipt says so.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {digestOf} from '../../hub/connector-standing.js'
import {asks, limits} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {createProducts} from '../../hub/engine-products.js'
import {createPageReader} from '../../hub/page-read.js'
import {notesKind} from '../../hub/products-notes.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'
import {connection} from '../support/journal-entries.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'
import {createWorld, ids, machineList} from '../support/world.js'

const AGENT = 'conn_agent'
const DAY = 86_400_000
const passed = {standing: () => true}
const yes = {passport: true, owner: true}
const pressed = {
  version: 2,
  reasoning_start: 'press',
  task_and_workflow_start: 'press',
  device_action: 'press',
  own_note_save: 'press',
  web_address: 'press'
}
const HOST = 'docs.example.com'
const PAGE = 'https://' + HOST + '/guide'

let made = 0
// A grant as the hub makes it when the owner gives one.
const grant = (w, name, covers) => {
  const id = 'stand_' + String(++made).padStart(22, '0')
  const given = {by: ids.account, at: w.clock.now(), surface: 'app'}
  return {name, id, connection: AGENT, covers, given, digest: digestOf(id, AGENT, name, covers, given)}
}
const switchesOf = grants => {
  const switches = {...pressed}
  for (const {name, ...held} of grants)
    switches[name] = {value: 'standing', grants: [...(switches[name].grants ?? []), held]}
  return switches
}

// The owner's change of the agent's record, by the engine's own entry.
async function change(w, op, over) {
  const record = {...w.view.connection(AGENT), ...over}
  const answer = await w.done(
    w.engine.change({requester: w.owner.requester, change: {op, id: AGENT, record, by: 'owner', confirmed: yes}})
  )
  assert.equal(answer.ok, true, op + ' refused: ' + answer.code + ' at ' + answer.at)
  return answer.connection
}
const give = (w, ...grants) => change(w, 'widen', {switches: switchesOf(grants)})
const takeBack = w => change(w, 'narrow', {switches: {...pressed}})
// The scopes that the record keeps, all of them or only those named.
const only = (w, ...scopes) =>
  change(w, 'narrow', {scopes: w.view.connection(AGENT).scopes.filter(held => scopes.includes(held.scope))})

const world = options => createWorld({gates: passed, ...options})
const byAgent = (w, action, input) => w.start(action, input, {by: w.agent})
const receiptOf = (w, result) =>
  [...w.entries('effect.settled'), ...w.entries('read'), ...w.entries('launch.settled')]
    .map(entry => entry.receipt)
    .find(receipt => receipt.id === result.ids.receipt)
const named = (held, approver) =>
  assert.deepEqual(approver, {
    kind: 'standing',
    id: held.id,
    surface: 'none',
    proofClass: 'none',
    card: null,
    digest: held.digest,
    at: held.given.at
  })
const waits = result => {
  assert.equal(result.state, 'waiting', 'waits, got ' + result.state + ' ' + result.problem)
  assert.notEqual(result.waiting, null)
}
const cards = w => w.entries('handoff.raised').length

const draftNew = async (w, title = 'Agent note') => {
  const drafted = await byAgent(w, 'notes.draft.new', {title, content: 'What the agent wrote.'})
  assert.equal(drafted.state, 'done', drafted.problem)
  return drafted.data.find(item => item.kind === 'draft').source.id
}

// ---------------------------------------------------------------- web_address

// A web port of the test's own: it keeps what the engine handed it.
const webOf = (pages, asked) => clock => ({
  async fetch(address, {only}) {
    asked.push({address, only})
    const page = pages[address]
    if (!page) return {ok: false, code: 'unsupported'}
    const bytes = Buffer.from(page)
    return {ok: true, text: page, bytes: bytes.length, sha: sha(page), at: clock.now()}
  }
})
const html = body => ({
  status: 200,
  headers: {'content-type': 'text/html; charset=utf-8'},
  body: Buffer.from('<html><body>' + body + '</body></html>')
})
// The real reader over a made-up server and a made-up resolver: no network.
const readerOf = (pages, requests) => clock =>
  createPageReader({
    clock,
    surfaces: createSurfaces({portal: 'https://luma.example.com', hosts: []}),
    resolve: async () => '93.0.0.1',
    request(call) {
      requests.push('https://' + call.host + call.path)
      return Promise.resolve(pages['https://' + call.host + call.path] ?? html('Nothing.'))
    }
  })

test('the reader gets only with the host of the grant, and null for a read that was pressed. With the real reader a redirect to a second host makes no request there', async () => {
  const asked = []
  const w = await world({web: webOf({[PAGE]: 'The guide.', 'https://other.example.com/': 'Other.'}, asked)})
  await only(w, 'web:read', 'status')
  const held = grant(w, 'web_address', {host: HOST})
  await give(w, held)

  const read = await byAgent(w, 'web.read', {address: PAGE})
  assert.equal(read.state, 'done', read.problem)
  assert.equal(cards(w), 0)
  named(held, receiptOf(w, read).approver)
  assert.deepEqual(asked, [{address: PAGE, only: HOST}])

  // Another host waits for its press, and the pressed read is followed as before.
  const other = await byAgent(w, 'web.read', {address: 'https://other.example.com/'})
  waits(other)
  const after = await w.answer(other)
  assert.equal(after.state, 'done', after.problem)
  assert.deepEqual(asked.at(-1), {address: 'https://other.example.com/', only: null})
  assert.equal(receiptOf(w, after).approver, null)

  // The real reader: the first host sends the read on to a second one, and nothing is asked there.
  const requests = []
  const moved = {status: 302, headers: {location: 'https://second.example.com/landing'}, body: Buffer.alloc(0)}
  const real = await world({web: readerOf({[PAGE]: moved}, requests)})
  await only(real, 'web:read', 'status')
  await give(real, grant(real, 'web_address', {host: HOST}))
  const stopped = await byAgent(real, 'web.read', {address: PAGE})
  assert.equal(stopped.state, 'blocked')
  assert.deepEqual(requests, [PAGE])
  assert.equal(cards(real), 0)
})

// ---------------------------------------------------------------- the five names

// The coordinator can also run a task, and both of its routes can hold a hard limit on cost.
const capped = () =>
  machineList().map(one => {
    if (one.id !== ids.coordinator) return one
    const claude = machineList().find(other => other.id === ids.desk).providers[0]
    const task = {...claude, id: 'route-hub-claude', host: ids.coordinator, connection: 'pc-hub-claude', bridge: false}
    return {...one, providers: [...one.providers, task].map(route => ({...route, cap: 'enforced'}))}
  })
const head = {
  epoch: 1,
  workspace: ids.workspace,
  account: ids.account,
  run: null,
  step: null,
  operation: null,
  requester: {
    kind: 'coordinator',
    id: ids.coordinator,
    account: ids.account,
    machine: ids.coordinator,
    grant: 'none',
    origin: 'none'
  }
}
// The owner's yes to a provider on the coordinator, at this moment.
const consent = (w, provider) =>
  w.parts.journal.transact(
    () => ({
      entries: [
        {
          ...head,
          type: 'setting',
          name: `providers.consent.${ids.coordinator}.${provider}`,
          value: {at: w.clock.now(), name: provider, to: 'bound'}
        }
      ],
      changes: []
    }),
    {flush: true, lane: 'owner'}
  )
// The agent may also run a task with claude on the coordinator.
const tasksHere = w =>
  change(w, 'widen', {
    scopes: w.view.connection(AGENT).scopes.map(held =>
      held.scope === 'tasks:run'
        ? {
            ...held,
            targets: [...held.targets, ids.coordinator],
            providers: [...held.providers, {machine: ids.coordinator, provider: 'claude'}]
          }
        : held
    )
  })
const timer = (over = {}) => ({machine: ids.desk, action: 'timer', seconds: 60, ...over})
const taskOn = (over = {}) => ({
  machine: ids.coordinator,
  provider: 'claude',
  goal: 'Tidy up.',
  mode: 'default',
  ...over
})

test('standing-grant-only-what-it-names', async () => {
  // web_address: the named host, and another host waits.
  {
    const w = await world({web: webOf({[PAGE]: 'The guide.'}, [])})
    await only(w, 'web:read', 'status')
    const held = grant(w, 'web_address', {host: HOST})
    await give(w, held)
    const read = await byAgent(w, 'web.read', {address: PAGE})
    assert.equal(read.state, 'done', read.problem)
    named(held, receiptOf(w, read).approver)
    assert.equal(cards(w), 0)
    waits(await byAgent(w, 'web.read', {address: 'https://www.example.com/guide'}))
  }
  // device_action: the named action on the named machine, and another action waits.
  {
    const w = await world()
    const held = grant(w, 'device_action', {machine: ids.desk, actions: ['timer'], until: w.clock.now() + DAY})
    await give(w, held)
    const done = await byAgent(w, 'devices.run.timer', timer())
    assert.equal(done.state, 'done', done.problem)
    named(held, receiptOf(w, done).approver)
    assert.equal(cards(w), 0)
    assert.equal(w.machines.effects.length, 1)
    waits(await byAgent(w, 'devices.run.volume', {machine: ids.desk, action: 'volume', level: 20}))
    assert.equal(w.machines.effects.length, 1)
  }
  // own_note_save: a new note from the connection's own draft, and a change to the owner's note waits.
  {
    const w = await world()
    const held = grant(w, 'own_note_save', {})
    await give(w, held)
    const draft = await draftNew(w)
    const raised = cards(w)
    const saved = await byAgent(w, 'notes.save', {draft})
    assert.equal(saved.state, 'done', saved.problem)
    named(held, receiptOf(w, saved).approver)
    // The draft's own card is all that was raised, and it went with the draft.
    assert.equal(cards(w), raised)
    assert.deepEqual(w.view.waiting({}), [])
    assert.equal(w.view.draft(draft).closed, 'saved')
    const change = await byAgent(w, 'notes.draft.change', {note: ids.note, base_revision: 1, content: 'Changed.'})
    const theirs = change.data.find(item => item.kind === 'draft').source.id
    waits(await byAgent(w, 'notes.save', {draft: theirs}))
    assert.equal(w.view.draft(theirs).closed ?? null, null)
  }
  // task_and_workflow_start: the named provider, machine and mode, and another mode waits.
  {
    const w = await world({machines: capped()})
    await tasksHere(w)
    await consent(w, 'claude')
    const held = grant(w, 'task_and_workflow_start', {
      kind: 'task',
      provider: 'claude',
      machine: ids.coordinator,
      mode: 'default'
    })
    await give(w, held)
    w.machines.script({events: [{type: 'report', text: 'Tidied.', outcome: 'reported', files: []}]})
    const ran = await byAgent(w, 'tasks.run', taskOn())
    assert.equal(ran.state, 'reported', ran.problem)
    named(held, w.machines.launches[0].launch.approver)
    assert.equal(cards(w), 0)
    waits(await byAgent(w, 'tasks.run', taskOn({provider: 'codex', machine: ids.laptop})))
    assert.equal(w.machines.launches.length, 1)
  }
  // reasoning_start: the named provider on the named machine, and a provider that was agreed to later waits.
  {
    const w = await world({machines: capped(), lines: [{text: 'Here it is.'}]})
    await consent(w, 'model')
    const held = grant(w, 'reasoning_start', {provider: 'model', machine: ids.coordinator, model: 'any'})
    await give(w, held)
    const asked = await byAgent(w, 'luma.ask', {text: 'What is planned?'})
    assert.equal(asked.state, 'done', asked.problem)
    named(held, receiptOf(w, asked).approver)
    assert.equal(cards(w), 0)
    assert.equal(w.models.calls.length, 1)
    await w.clock.advance(1000)
    await consent(w, 'model')
    waits(await byAgent(w, 'luma.ask', {text: 'And after that?'}))
    assert.equal(w.models.calls.length, 1)
  }
})

// ---------------------------------------------------------------- what is never covered

const lookTool = id => ({name: 'look_up', input: {kind: 'tool', id}})
const deviceGrant = (w, over = {}) =>
  grant(w, 'device_action', {machine: ids.desk, actions: ['timer'], until: w.clock.now() + DAY, ...over})

test('all that is never covered still waits, one case for each line of NEVER', async () => {
  // The gate press-needs-presence has not passed on this computer.
  {
    const w = await createWorld()
    await give(w, deviceGrant(w))
    waits(await byAgent(w, 'devices.run.timer', timer()))
    assert.equal(w.machines.effects.length, 0)
  }
  // The hosted door: its record takes no grant, so nothing can be honoured there.
  {
    const w = await world()
    const record = {...w.view.connection(AGENT), id: 'conn_hosted', door: 'hosted', label: 'cloud'}
    const one = {...deviceGrant(w), connection: 'conn_hosted'}
    one.digest = digestOf(one.id, one.connection, 'device_action', one.covers, one.given)
    const made = await w.done(
      w.engine.change({
        requester: w.owner.requester,
        change: {
          op: 'make',
          id: record.id,
          record: {...record, switches: switchesOf([one])},
          by: 'owner',
          confirmed: yes
        }
      })
    )
    assert.equal(made.ok, false)
    assert.equal(w.view.connection('conn_hosted') ?? null, null)
  }
  // A step of an asked run, which is also the child of that run: the task that the turn hands over waits for its own
  // card, although a grant names that very task.
  {
    const w = await world({
      machines: capped(),
      lines: [{use: [{name: 'hand_over', input: taskOn()}]}, {text: 'Done.'}]
    })
    await tasksHere(w)
    await consent(w, 'model')
    await consent(w, 'claude')
    await give(
      w,
      grant(w, 'reasoning_start', {provider: 'model', machine: ids.coordinator, model: 'any'}),
      grant(w, 'task_and_workflow_start', {kind: 'task', provider: 'claude', machine: ids.coordinator, mode: 'default'})
    )
    const asked = await byAgent(w, 'luma.ask', {text: 'Tidy up.'})
    waits(asked)
    assert.equal(w.view.handoff(asked.waiting.handoff).class, 'start')
    assert.equal(w.machines.launches.length, 0)
  }
  // A bridge call of a provider that a grant started: its timer waits too.
  {
    const w = await world({machines: capped()})
    await tasksHere(w)
    await consent(w, 'claude')
    await give(
      w,
      grant(w, 'task_and_workflow_start', {
        kind: 'task',
        provider: 'claude',
        machine: ids.coordinator,
        mode: 'default'
      }),
      deviceGrant(w)
    )
    const hub = capped().find(one => one.id === ids.coordinator)
    assert.equal(hub.providers.at(-1).provider, 'claude')
    w.machines.record(ids.coordinator).providers.at(-1).bridge = true
    await w.machines.catalogue.refresh?.(ids.coordinator)
    w.machines.script({events: [{type: 'tool', tool: 'devices_run', input: {...timer(), key: KEY}}]})
    await byAgent(w, 'tasks.run', taskOn())
    await w.settle()
    assert.equal(w.machines.launches.length, 1)
    assert.equal(w.machines.effects.length, 0)
    assert.equal(w.entries('handoff.raised').filter(entry => entry.class === 'approval').length, 1)
  }
  // Another route than the one that was named: the grant names the local provider, and the ask goes to the model.
  {
    const w = await world({machines: capped(), lines: [{text: 'Here.'}]})
    await consent(w, 'model')
    await consent(w, 'local')
    await give(w, grant(w, 'reasoning_start', {provider: 'local', machine: ids.coordinator, model: 'any'}))
    waits(await byAgent(w, 'luma.ask', {text: 'What is planned?'}))
    assert.equal(w.models.calls.length, 0)
  }
  // A connection that is not active starts nothing, grant or not.
  {
    const w = await world()
    await give(w, deviceGrant(w))
    await change(w, 'pause', {})
    const refused = await byAgent(w, 'devices.run.timer', timer())
    assert.deepEqual([refused.state, refused.problem], ['denied', 'paused'])
    assert.equal(w.machines.effects.length, 0)
  }
  // A grant that was given after now.
  {
    const w = await world()
    const later = deviceGrant(w)
    later.given = {...later.given, at: w.clock.now() + 60_000}
    later.digest = digestOf(later.id, AGENT, 'device_action', later.covers, later.given)
    await give(w, later)
    waits(await byAgent(w, 'devices.run.timer', timer()))
    assert.equal(w.machines.effects.length, 0)
  }
  // What has no name among the five: a clipboard write on the machine of a device grant.
  {
    const w = await world()
    await give(w, deviceGrant(w, {actions: ['timer', 'volume', 'window']}))
    waits(await byAgent(w, 'devices.run.clipboard', {machine: ids.desk, action: 'clipboard', text: 'copied'}))
    assert.equal(w.machines.effects.length, 0)
  }
})
const KEY = '4e700000-0000-4000-8000-000000990001'

// ---------------------------------------------------------------- a record of a wrong form

// The record of the agent, written into the store behind every part, and the engine started again over it.
async function planted(w, changed) {
  const seeded = w.entries('connection').findLast(entry => entry.record.id === AGENT)
  const seq = Math.max(...w.entries().map(entry => entry.seq)) + 1
  await w.store.append({entries: [{...seeded, seq, record: {...seeded.record, ...changed}}], changes: [], flush: true})
  await w.restart({crash: false})
}

test('a value, a name or a grant of a wrong form planted in the store and in a backup: the reads stay, an action that waits for a press answers scope_needed, and nothing is reserved or started', async () => {
  const forms = w => {
    const good = deviceGrant(w)
    const {name, ...held} = good
    return [
      ['a value', {...pressed, device_action: 'standing'}],
      ['a name', {...pressed, whole_workflow: 'press'}],
      [
        'a grant',
        {...pressed, device_action: {value: 'standing', grants: [{...held, digest: 'sha256:' + '0'.repeat(64)}]}}
      ]
    ]
  }
  for (const index of [0, 1, 2]) {
    const w = await world()
    const [what, switches] = forms(w)[index]
    await planted(w, {switches})
    assert.deepEqual(w.view.connection(AGENT).switches, switches, what)
    const read = await byAgent(w, 'notes.read', {note: ids.note})
    assert.equal(read.state, 'done', what)
    const before = w.entries().length
    const refused = await byAgent(w, 'devices.run.timer', timer())
    assert.deepEqual([refused.state, refused.problem], ['denied', 'scope_needed'], what)
    const since = w
      .entries()
      .slice(before)
      .map(entry => entry.type)
    assert.deepEqual(
      since.filter(type => type !== 'activity'),
      [],
      what
    )
    assert.equal(w.machines.effects.length, 0, what)
  }
  // In a backup: the record comes back with the hold of a restore, and the grant steps refuse it as it stands.
  {
    const w = await world()
    const [, switches] = forms(w)[0]
    await planted(w, {switches, holds: [{kind: 'restore', by: 'backup', at: w.clock.now()}]})
    const refused = await byAgent(w, 'devices.run.timer', timer())
    assert.deepEqual([refused.state, refused.problem], ['denied', 'restored'])
    const again = await w.done(
      w.engine.change({
        requester: w.owner.requester,
        change: {op: 'regrant', id: AGENT, record: null, by: 'owner', confirmed: yes}
      })
    )
    assert.deepEqual([again.ok, again.at], [false, 'switches'])
    assert.equal(w.entries('operation.reserved').length, 0)
    assert.equal(w.machines.effects.length, 0)
  }
})

// ---------------------------------------------------------------- taken back

test('taken back between start and effect: a card at the effect, nothing handed over. Taken back within a dispatch: no further call of the model', async () => {
  // A Save: the grant goes between the commit's admission and its effect.
  {
    let w = null,
      taken = null
    const gate = real => ({
      check(view, call) {
        const answer = real.check(view, call)
        if (call.origin?.[0] === 'commit' && call.point === 'admit' && answer.standing) taken = takeBack(w)
        return answer
      }
    })
    w = await world({parts: {gate}})
    await give(w, grant(w, 'own_note_save', {}))
    const draft = await draftNew(w)
    const notes = w.view.rows('notes').length
    const saved = await byAgent(w, 'notes.save', {draft})
    await taken
    assert.deepEqual([saved.state, saved.problem], ['blocked', 'scope_needed'])
    // The draft keeps its card, and nothing was written.
    const open = w.view.waiting({})
    assert.deepEqual(
      open.map(card => card.class),
      ['save']
    )
    assert.equal(w.view.draft(draft).closed ?? null, null)
    assert.equal(w.view.rows('notes').length, notes)
    assert.equal(w.entries('draft.closed').length, 0)
    // The owner's Save on that card still saves it.
    const pressedSave = await w.answer(open[0].id, 'save')
    assert.equal(pressedSave.state, 'done', pressedSave.problem)
    assert.equal(w.view.rows('notes').length, notes + 1)
  }
  // A command for a machine: the grant goes before the hand-over, and nothing is sent.
  {
    let w = null,
      taken = null
    const gate = real => ({
      check(view, call) {
        const answer = real.check(view, call)
        if (call.point === 'admit' && answer.standing) taken = takeBack(w)
        return answer
      }
    })
    w = await world({parts: {gate}})
    await give(w, deviceGrant(w))
    const done = await byAgent(w, 'devices.run.timer', timer())
    await taken
    assert.deepEqual([done.state, done.problem], ['blocked', 'scope_needed'])
    assert.equal(w.machines.effects.length, 0)
    assert.equal(w.machines.sent('do').length, 0)
  }
  // An ask: the grant goes while the first call of the model runs, and no second call is made.
  {
    const w = await world({
      machines: capped(),
      lines: [{hold: true, use: [lookTool('notes.search')]}, {text: 'Done.'}]
    })
    await consent(w, 'model')
    await give(w, grant(w, 'reasoning_start', {provider: 'model', machine: ids.coordinator, model: 'any'}))
    const asked = await byAgent(w, 'luma.ask', {text: 'Look this up.'})
    assert.equal(asked.state, 'running')
    assert.equal(w.models.calls.length, 1)
    await takeBack(w)
    w.models.release()
    await w.settle()
    assert.equal(w.models.calls.length, 1)
    const ended = await w.call('inspect', {operation: asked.ids.operation}, {by: w.agent})
    assert.deepEqual([ended.state, ended.problem], ['blocked', 'scope_needed'])
  }
})

// ---------------------------------------------------------------- the ceiling, the limits and the raise

test('an ask under a grant keeps the ceiling, the limits and one raise. The 31st of a day is limit_reached', async () => {
  const w = await world({
    machines: capped(),
    lines: Array.from({length: limits.raisesPerDay}, () => ({text: 'Here it is.'}))
  })
  await consent(w, 'model')
  await give(w, grant(w, 'reasoning_start', {provider: 'model', machine: ids.coordinator, model: 'any'}))
  for (let n = 1; n <= limits.raisesPerDay; n++) {
    const asked = await byAgent(w, 'luma.ask', {text: 'Question ' + n})
    assert.equal(asked.state, 'done', n + ': ' + asked.problem)
    await w.clock.advance(60_000)
  }
  // Each one reserved what a pressed ask reserves, with a run place of its own, and counted as one card of the day.
  const held = w.entries('limit.reserved')
  assert.equal(held.length, limits.raisesPerDay)
  for (const ask of held)
    assert.deepEqual(
      [ask.runs, ask.asks, ask.raises, ask.calls, ask.wallMs, ask.outputBytes],
      [1, 1, 1, asks.words.calls, asks.words.wallMs, asks.words.outputBytes]
    )
  assert.equal(cards(w), 0)
  const over = await byAgent(w, 'luma.ask', {text: 'One more'})
  assert.deepEqual([over.state, over.problem], ['denied', 'limit_reached'])
  assert.equal(w.models.calls.length, limits.raisesPerDay)
})

// ---------------------------------------------------------------- the setting

test('setting hosted true and false writes that setting alone, and true and false as before write connections', async () => {
  const w = await world()
  const set = async setting => {
    const before = w.entries().length
    const answer = await w.done(w.engine.change({requester: w.owner.requester, setting}))
    assert.deepEqual(answer, {ok: true, connection: null})
    return w
      .entries()
      .slice(before)
      .map(({type, name, value}) => ({type, name, value}))
  }
  assert.deepEqual(await set({name: 'hosted', value: true}), [{type: 'setting', name: 'hosted', value: true}])
  assert.deepEqual(w.parts.access.settings(w.view), {connections: true, hosted: true})
  assert.deepEqual(await set({name: 'hosted', value: false}), [{type: 'setting', name: 'hosted', value: false}])
  assert.deepEqual(w.parts.access.settings(w.view), {connections: true, hosted: false})
  assert.deepEqual(await set(false), [{type: 'setting', name: 'connections', value: false}])
  assert.deepEqual(await set(true), [{type: 'setting', name: 'connections', value: true}])
  assert.deepEqual(await set({name: 'connections', value: false}), [
    {type: 'setting', name: 'connections', value: false}
  ])
  assert.deepEqual(w.parts.access.settings(w.view), {connections: false, hosted: false})
})

// ---------------------------------------------------------------- a steer

const steerKey = n => '4e700000-0000-4000-8000-' + String(980000 + n).padStart(12, '0')
const carried = (w, marker) => w.models.calls.map(call => call.parts.filter(part => part.text === marker).length)

test('a steer by a connection on an ask that a grant started, with no start card, is held and enters no call, also after the grant was taken back', async () => {
  const w = await world({
    machines: capped(),
    lines: [
      {hold: true, use: [lookTool('notes.search')]},
      {text: 'Done.'},
      {hold: true, use: [lookTool('notes.search')]}
    ]
  })
  await consent(w, 'model')
  await give(w, grant(w, 'reasoning_start', {provider: 'model', machine: ids.coordinator, model: 'any'}))
  const asked = await byAgent(w, 'luma.ask', {text: 'Look this up.'})
  assert.equal(cards(w), 0)
  await w.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: steerKey(1)}, {by: w.agent})
  assert.equal(w.entries('steered')[0].applied, 'held')
  w.models.release()
  await w.settle()
  assert.deepEqual(carried(w, 'steer-marker'), [0, 0])

  const second = await byAgent(w, 'luma.ask', {text: 'Look that up.'})
  await takeBack(w)
  await w.call('steer', {operation: second.ids.operation, text: 'later-marker', key: steerKey(2)}, {by: w.agent})
  assert.equal(w.entries('steered')[1].applied, 'held')
  w.models.release()
  await w.settle()
  assert.deepEqual(carried(w, 'later-marker'), [0, 0, 0])
  assert.equal(cards(w), 0)
})

// ---------------------------------------------------------------- a note of the connection, in a real workspace

// A real host over a temporary folder, with one local connection that may draft and save notes.
async function realNotes(t) {
  const n = await notesWorld(t, {
    ports: clock => ({gates: passed, products: createProducts({kinds: [notesKind({clock})]})})
  })
  const {host, constellation, clock} = n
  const person = {account: {id: account, standing: 'owner'}, constellation, workspace, machine: host.machine}
  const plain = {handle: null, capability: null, peer: null, proof: null}
  const owner = {via: 'app', ...person, ...plain, deviceClass: 'hub', shares: 0, label: null, insideRun: null}
  const door = {via: 'local', ...person, ...plain, deviceClass: 'hub', shares: 0, label: 'mine', insideRun: false}
  const registry = host.parts.registry
  const scopes = ['notes:read', 'notes:draft', 'notes:write'].map(scope => ({
    scope,
    targets: 'none',
    providers: 'none',
    universes: 'none',
    automations: 'none',
    actions: registry.actions.filter(row => row.scope === scope).map(row => row.id)
  }))
  const id = 'conn_notes'
  const given = {by: account, at: clock.now(), surface: 'app'}
  const held = {id: 'stand_' + 'n'.repeat(22), connection: id, covers: {}, given}
  held.digest = digestOf(held.id, id, 'own_note_save', {}, given)
  const record = connection({
    id,
    account,
    confirmedBy: account,
    constellation,
    scopes,
    registryRevision: registry.revision,
    switches: {...pressed, own_note_save: {value: 'standing', grants: [held]}}
  })
  const made = await host.change({
    requester: host.stamp(owner).requester,
    change: {op: 'make', id, record, by: null, confirmed: yes},
    setting: true
  })
  assert.equal(made.ok, true, made.code)
  let keys = 0
  // A call of the agent. Time moves until it has its answer.
  const agent = async (action, input) => {
    const key = '4e700000-0000-4000-8000-' + String(970000 + ++keys).padStart(12, '0')
    const pending = host.contract.start({
      channel: door,
      requester: host.stamp(door).requester,
      input: {action, input, key},
      signal: new AbortController().signal
    })
    let there = false
    pending.then(
      () => (there = true),
      () => (there = true)
    )
    for (let passed = 0; !there && passed < 60_000; passed += 100) await clock.advance(100)
    return pending
  }
  const drafted = result => result.data.find(item => item.kind === 'draft').source.id
  // A new note that the agent drafted and saved under its grant. Answers the ID of the note.
  async function ownNote(title) {
    const draft = await agent('notes.draft.new', {title, content: 'What the agent wrote.'})
    assert.equal(draft.state, 'done', draft.problem)
    const saved = await agent('notes.save', {draft: drafted(draft)})
    assert.equal(saved.state, 'done', saved.problem)
    const note = host.view.rows('notes').find(row => row.title === title)
    assert.equal(note.draftedBy.id, id)
    return note
  }
  // The agent's next change to that note, and its save.
  async function saveAgain(note) {
    const row = host.view.row('notes', note)
    const draft = await agent('notes.draft.change', {note, base_revision: row.revision, content: 'More.'})
    assert.equal(draft.state, 'done', draft.problem)
    return agent('notes.save', {draft: drafted(draft)})
  }
  return {...n, id, held, agent, ownNote, saveAgain}
}

test('a note that is shared, and another that the owner edits, by the real ways of Contract 5.11: the next save of the connection waits for its press', async t => {
  const w = await realNotes(t)
  const {host} = w
  // While nothing has happened to its note, the agent's later change is saved too.
  const kept = await w.ownNote('Kept')
  const again = await w.saveAgain(kept.id)
  assert.equal(again.state, 'done', again.problem)

  // Shared: the public mark of the note.
  const shared = await w.ownNote('Shared')
  await host.workspace.aside({account, id: 'shared_notes', change: () => JSON.stringify([shared.id])})
  waits(await w.saveAgain(shared.id))

  // Edited by the owner, by submit.
  const edited = await w.ownNote('Edited')
  const row = host.view.row('notes', edited.id)
  const answer = await host.workspace.submitLocal({
    account,
    device: 'mac',
    operation: 'op_owner_edit',
    kind: 'note',
    id: edited.id,
    base: row.revision,
    change: {op: 'edit', fields: {text: 'The owner wrote this'}},
    on: {text: row.body.text}
  })
  assert.equal(answer.outcome, 'applied', answer.code)
  waits(await w.saveAgain(edited.id))

  // The note that nothing happened to is still saved without a press.
  const still = await w.saveAgain(kept.id)
  assert.equal(still.state, 'done', still.problem)
})
