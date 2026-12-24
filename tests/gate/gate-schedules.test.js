import {test} from 'node:test'
import assert from 'node:assert/strict'
import {consentSha, grantOf} from '../../hub/automation-holds.js'
import {actor, asks} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {account, agent, createHarness, machine, owner, registry} from '../support/gate.js'

const other = 'a11ce000-0000-4000-8000-000000000003'
const occurrence = 'occ_' + 'o'.repeat(43)
const offered = registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)
const route = {
  id: 'route_1',
  revision: 'r1',
  host: machine,
  provider: 'codex',
  model: 'm',
  effort: null,
  cap: 'bounded'
}
const routes = {
  size: () => ({bytes: 0, images: 0, audio: 0}),
  choose: () => ({ok: true, route}),
  changed: () => ({same: true, route})
}
const scheduled = {...owner, kind: 'schedule', id: 'sched_1'}
const template = {action: 'luma.ask', input: {text: 'Say the time.', references: [], machine}, pin: null, budget: null}

// ---------------------------------------------------------------- rows

const tables = {schedule: 'schedules', goal: 'goals', note: 'notes', automation: 'automations', draft: 'drafts'}
const itemRow = (kind, id, body, more = {}) => ({
  kind,
  id,
  revision: 1,
  account,
  status: 'known',
  title: 'Flow',
  author: owner.author,
  restrictedTo: 'none',
  draftedBy: null,
  body,
  ...more
})
const rowProducts = h => ({item: (_, {kind, id}) => h().rows.tables[tables[kind]]?.[id] ?? null})
function harness(over = {}) {
  let h
  h = createHarness({...over, products: {...rowProducts(() => h), ...over.products}})
  return h
}
const put = (h, table, row) => {
  h.rows.tables[table] ??= {}
  h.rows.tables[table][row.id] = row
  return row
}
function schedule(h, body = {}, id = 'sched_1') {
  const row = itemRow('schedule', id, {
    status: 'active',
    automation: null,
    timing: {cadence: 'daily', firstAt: '2027-01-01T09:00:00.000Z', timeZone: 'UTC', minutes: null},
    template,
    ceiling: null,
    exact: null,
    reviewed: null,
    ...body
  })
  row.body.consent = {sha: consentSha(row), grant: grantOf(h.view, row.body.template, offered)}
  return put(h, 'schedules', row)
}
const goal = (h, body = {}) =>
  put(
    h,
    'goals',
    itemRow('goal', 'goal_1', {
      status: 'active',
      requester: actor(owner),
      budget: null,
      pin: null,
      reviewed: null,
      ...body
    })
  )
const about = (kind, id) => ({kind, id})
const bySchedule = about('schedule', 'sched_1')

// A start: of the keeper on the schedule's channel, or of the owner with a key.
let count = 0
function start(h, more = {}) {
  const {requester = scheduled, via = requester.kind === 'schedule' ? 'schedule' : 'app'} = more
  const n = ++count
  const run = more.run ?? 'run_start_' + n
  const call = {
    point: 'admit',
    channel: {
      via,
      requester,
      handle: requester.id,
      account: {id: account, standing: 'owner'},
      deviceClass: via === 'paired' ? 'desktop' : 'hub',
      shares: 0,
      insideRun: false
    },
    requester,
    entry: 'start',
    action: more.action ?? 'luma.ask',
    input: more.input ?? template.input,
    key: 'key' in more ? more.key : via === 'schedule' ? occurrence : 'k'.repeat(21) + n,
    fresh: 'op_fresh_' + n,
    separateFrom: null,
    chat: null,
    base: more.base ?? null,
    deadline: null,
    minted: false,
    review: false,
    run,
    origin: null,
    operation: null,
    handoff: null,
    admission: null,
    ask: more.ask ?? null,
    about: 'about' in more ? more.about : via === 'schedule' ? about('schedule', requester.id) : null
  }
  const answer = h.gate.check(h.view, call)
  if (answer.ok && answer.changes?.length) h.keep(answer, call.action, requester, run)
  return {...answer, run}
}

// A run that stands about a schedule or a goal.
function running(h, run, kind, id, fields = {}) {
  h.opened(run, {fields: {about: about(kind, id), ...fields}})
  h.rows.about.set(kind + ':' + id, [...(h.rows.about.get(kind + ':' + id) ?? []), run])
}
const refused = (answer, code, at = null) => {
  assert.equal(answer.ok, false, 'the gate said yes')
  assert.deepEqual([answer.code, answer.at], [code, at])
}
const nothingReserved = answer => assert.ok(!answer.reservation && !(answer.changes?.length > 0))

// ---------------------------------------------------------------- a start about a schedule or a goal

test('via schedule with no key, a short key or a key that is no occurrence: key_required, and nothing is reserved (gate list 85)', () => {
  for (const key of [null, 'occ_short', 'k'.repeat(47)]) {
    const h = harness()
    schedule(h)
    const answer = start(h, {key})
    refused(answer, 'key_required')
    nothingReserved(answer)
  }
  const h = harness()
  schedule(h)
  assert.equal(start(h).ok, true)
})

test('a paused, held or missing schedule, and an input that is not the template: not_found', () => {
  const paused = harness()
  schedule(paused, {status: 'paused'})
  refused(start(paused), 'not_found')
  const held = harness()
  const row = schedule(held)
  row.body.consent = null
  refused(start(held), 'not_found')
  refused(start(harness()), 'not_found')
  const changed = harness()
  schedule(changed)
  refused(start(changed, {input: {...template.input, text: 'Say the date.'}}), 'not_found')
  refused(start(changed, {action: 'automations.run', input: {automation: 'flow_1', revision: 1}}), 'not_found')
  // The owner may start a paused one, and not a held one.
  assert.equal(start(paused, {requester: owner, about: bySchedule}).ok, true)
  refused(start(held, {requester: owner, about: bySchedule}), 'not_found')
})

test('the same occurrence twice, also from another host with the same rows, and while its first run is still open: the first operation comes back. The same for Run now and for a goal whose first run reserved all that was left', () => {
  const h = harness()
  schedule(h)
  const first = start(h)
  assert.equal(first.ok, true, first.code)
  running(h, first.run, 'schedule', 'sched_1')
  h.rows.operations.set(first.operation, {...h.rows.operations.get(first.operation), run: first.run})
  assert.equal(start(h).repeat, first.operation)
  const there = harness()
  Object.assign(there.rows, h.rows)
  assert.equal(start(there, {requester: {...scheduled, machine: other}}).repeat, first.operation)

  const now = {requester: owner, about: bySchedule, key: 'n'.repeat(22)}
  h.rows.about.clear()
  const ran = start(h, now)
  running(h, ran.run, 'schedule', 'sched_1')
  assert.equal(start(h, now).repeat, ran.operation)

  const spent = harness()
  goal(spent, {budget: {calls: 4, input: null, output: null}})
  const attempt = {requester: owner, about: about('goal', 'goal_1'), key: 'g'.repeat(22), ask: asks.words}
  const begun = start(spent, attempt)
  assert.equal(begun.ok, true, begun.code)
  running(spent, begun.run, 'goal', 'goal_1', {calls: ['c1', 'c2', 'c3', 'c4']})
  assert.equal(start(spent, attempt).repeat, begun.operation)
})

test('beside a run about the schedule that is not final: limit_reached with at schedule, for the owner too (gate list 74). A full run place is limit_reached without it', () => {
  const h = harness()
  schedule(h)
  running(h, 'run_open', 'schedule', 'sched_1', {state: 'waiting'})
  for (const who of [{}, {requester: owner, about: bySchedule}]) {
    const answer = start(h, who)
    refused(answer, 'limit_reached', 'schedule')
    nothingReserved(answer)
  }
  h.rows.runs.get('run_open').state = 'blocked'
  refused(start(h), 'limit_reached', 'schedule')
  h.rows.runs.get('run_open').reason = 'expired'
  assert.equal(start(h).ok, true)
  const full = harness({limits: {fits: () => ({ok: false, code: 'limit_reached'})}})
  schedule(full)
  refused(start(full, {ask: asks.words}), 'limit_reached')
})

test('about from a connection: invalid_input', () => {
  const h = harness()
  schedule(h)
  refused(start(h, {requester: agent, via: 'local', about: bySchedule}), 'invalid_input', 'about')
})

test('a goal with nothing left: budget_reached. With a rest the ask is the rest', () => {
  const asked = []
  const h = harness({
    limits: {
      fits: (_, __, ask) => {
        asked.push(ask)
        return {ok: true}
      }
    }
  })
  goal(h, {budget: {calls: 4, input: null, output: null}})
  const attempt = () => start(h, {requester: owner, about: about('goal', 'goal_1'), ask: asks.words})
  assert.equal(attempt().ok, true)
  assert.equal(asked.at(-1).calls, Math.min(4, asks.words.calls))
  running(h, 'run_a', 'goal', 'goal_1', {state: 'done', calls: ['c1', 'c2', 'c3', 'c4']})
  const answer = attempt()
  refused(answer, 'budget_reached')
  nothingReserved(answer)
  refused(start(h, {requester: owner, about: about('goal', 'goal_2')}), 'not_found')
  h.rows.tables.goals.goal_1.body.status = 'stopped'
  refused(attempt(), 'not_found')
})

test('a goal with tokens spent to its limit is budget_reached with nothing reserved, and with two calls left the ask has two calls and its usual outputBytes', () => {
  const asked = []
  const h = harness({
    limits: {
      fits: (_, __, ask) => {
        asked.push(ask)
        return {ok: true}
      }
    }
  })
  goal(h, {budget: {calls: 3, input: 100, output: 100}})
  running(h, 'run_a', 'goal', 'goal_1', {state: 'done', calls: ['c1']})
  h.view.call = () => ({settled: {usage: {input: 1, output: 1}}})
  const attempt = () => start(h, {requester: owner, about: about('goal', 'goal_1'), ask: asks.words})
  assert.equal(attempt().ok, true)
  assert.deepEqual([asked.at(-1).calls, asked.at(-1).outputBytes], [2, asks.words.outputBytes])
  h.view.call = () => ({settled: {usage: {input: 100, output: 1}}})
  const answer = attempt()
  refused(answer, 'budget_reached')
  nothingReserved(answer)
})

test('levels is asked with automations.schedule for a schedule and automations.run for a goal', () => {
  const pressed = {
    ...registry,
    action: id =>
      id === 'luma.ask' ? {...registry.action(id), review: {connection: 'press', owner: 'today'}} : registry.action(id)
  }
  const choice = name => ({machine, provider: name, model: null, effort: null, mode: null})
  const pin = choice('pinned')
  for (const [kind, word] of [
    ['schedule', 'automations.schedule'],
    ['goal', 'automations.run']
  ]) {
    const chosen = []
    const h = harness({
      registry: pressed,
      routes: {...routes, choose: spec => (chosen.push(spec), {ok: true, route})}
    })
    h.rows.settings.set('route.feature.' + word, choice(kind))
    if (kind === 'schedule') schedule(h, {template: {...template, pin}})
    else goal(h, {pin})
    const id = kind === 'schedule' ? 'sched_1' : 'goal_1'
    const answer = start(h, {requester: owner, about: about(kind, id)})
    assert.equal(answer.ok, true, answer.code)
    assert.deepEqual([chosen[0].feature, chosen[0].saved], [choice(kind), pin])
  }
})

test('a start with a base and an input that names a revision is invalid_input at base, for the app, the portal and a paired device, and no card is made', () => {
  const input = {automation: 'flow_1', revision: 2}
  for (const [requester, via] of [
    [owner, 'app'],
    [{...owner, kind: 'web'}, 'portal'],
    [{...owner, kind: 'device'}, 'paired']
  ]) {
    const h = harness()
    put(h, 'automations', itemRow('automation', 'flow_1', {}, {revision: 2}))
    const answer = start(h, {requester, via, action: 'automations.run', input, base: 2})
    refused(answer, 'invalid_input', 'base')
    assert.equal(answer.raise, null)
    assert.equal(start(h, {requester, via, action: 'automations.run', input}).ok, true)
  }
})

// ---------------------------------------------------------------- chats, drafts and children

test('a luma.ask into a chat that is marked deleted or gone is not_found, for every requester and before it is asked whose chat it is', () => {
  for (const mark of [
    {deleted: 5, gone: null},
    {deleted: null, gone: 5}
  ])
    for (const requester of [owner, agent]) {
      const h = harness()
      h.rows.texts.set('chatmark_chat_1', {text: JSON.stringify(mark)})
      h.view.chat = () => assert.fail('asked whose chat it is')
      const answer = start(h, {
        requester,
        via: requester === agent ? 'local' : 'app',
        input: {text: 'Go on.', chat: 'chat_1'}
      })
      refused(answer, 'not_found')
    }
})

test('automations.run inside an ask of a connection needs the grant by digest and its own card. Over the bridge it is unsupported', () => {
  const body = {name: 'Flow'}
  const input = {automation: 'flow_1', revision: 1}
  const granted = new Map([['automation:run', new Set([sha(body)])]])
  const outside = harness({rights: {automations: new Map()}})
  put(outside, 'automations', itemRow('automation', 'flow_1', body))
  refused(outside.step('automations.run', input, {requester: agent}), 'not_found')
  const h = harness({rights: {automations: granted}})
  put(h, 'automations', itemRow('automation', 'flow_1', body))
  const answer = h.step('automations.run', input, {requester: agent})
  assert.equal(answer.ok, true, answer.code)
  assert.deepEqual([answer.needs, answer.raise.class], ['press', 'start'])
  // A step of a run that is no ask, and a call over the bridge
  const flow = harness()
  put(flow, 'automations', itemRow('automation', 'flow_1', body))
  flow.opened('run_flow', {action: 'automations.run', fields: {kind: 'workflow'}})
  refused(flow.step('automations.run', input, {run: 'run_flow'}), 'unsupported')
  refused(bridge(flow, 'run_flow', 'automations.run', input), 'unsupported')
})

function bridge(h, run, action, input) {
  const requester = {...owner, kind: 'run', id: run}
  return h.gate.check(h.view, {
    point: 'arrive',
    channel: {via: 'bridge', requester, account: {id: account, standing: 'owner'}},
    requester,
    entry: 'start',
    action,
    input,
    key: 'b'.repeat(22),
    fresh: 'op_bridge_' + ++count,
    separateFrom: null,
    chat: null,
    base: null,
    deadline: null,
    minted: false,
    review: false,
    run,
    origin: ['bridge', run, 'launch_1'],
    operation: null,
    handoff: null,
    admission: null,
    ask: null,
    about: null
  })
}

test('a Save of a draft over a moved note where precheck says ok: the raise has the present revision. Where it says stale_revision: as before', () => {
  for (const verdict of [{ok: true}, {ok: false, code: 'stale_revision'}]) {
    let found = {ok: true}
    const h = harness({products: {precheck: () => found}})
    const note = put(h, 'notes', itemRow('note', 'note_1', {text: 'one'}))
    const drafted = h.step('notes.draft.change', {note: 'note_1', base_revision: 1, changes: []}, {requester: agent})
    assert.equal(drafted.ok, true, drafted.code)
    const handoff = h.raise(drafted)
    handoff.card = 'text_card'
    h.rows.texts.set('text_card', {text: '{}'})
    const id = 'draft_' + drafted.operation.slice(3)
    h.rows.drafts.set(id, {
      draft: id,
      operation: drafted.operation,
      requester: actor(agent),
      target: {kind: 'note', id: 'note_1'},
      base: 1,
      patchDigest: sha('patch'),
      expires: 9_000_000,
      closed: null
    })
    put(h, 'drafts', itemRow('draft', id, {note: 'note_1', patchDigest: sha('patch')}))
    note.revision = 2
    note.body = {text: 'two'}
    found = verdict
    const answer = h.press(handoff, 'save')
    if (!verdict.ok) {
      refused(answer, 'stale_revision')
      continue
    }
    assert.equal(answer.ok, true, answer.code)
    assert.equal(answer.raise.target.revision, 2)
    assert.equal(answer.raise.pinned.find(pin => pin.kind === 'note').revision, 2)
    nothingReserved(answer)
  }
})

// ---------------------------------------------------------------- the ceiling and the exact instruction

const ceiling = {actions: ['devices.run.timer', 'notes.draft.new'], device: machine, task: null, left: []}
const timer = (on = machine) => ({machine: on, action: 'timer', seconds: 60})
const ceilinged = (h, more = {}) => {
  schedule(h, {ceiling, ...more})
  h.opened('run_s', {requester: scheduled, fields: {about: bySchedule}})
}

test('a run about a schedule with a ceiling: a step and a bridge call outside it, and those of a child run, are unsupported with nothing reserved and no card. Inside it nothing changes, and with ceiling null neither. A start by the owner about it is held in the same way', () => {
  const outside = (answer, code = 'unsupported') => {
    refused(answer, code)
    nothingReserved(answer)
    assert.equal(answer.raise, null)
  }
  const h = harness()
  ceilinged(h)
  outside(h.step('devices.run.volume', {machine, action: 'volume', level: 3}, {requester: scheduled, run: 'run_s'}))
  outside(bridge(h, 'run_s', 'web.read', {address: 'https://a.example.com/'}))
  h.opened('run_child', {requester: scheduled, fields: {kind: 'child', parent: 'run_s'}})
  outside(h.step('devices.run.volume', {machine, action: 'volume', level: 3}, {requester: scheduled, run: 'run_child'}))
  assert.equal(h.step('devices.run.timer', timer(), {requester: scheduled, run: 'run_s'}).ok, true)
  // By hand of the owner: the run is about the schedule in the same way.
  h.opened('run_owner', {fields: {about: bySchedule}})
  outside(h.step('devices.run.volume', {machine, action: 'volume', level: 3}, {run: 'run_owner'}))

  const open = harness()
  schedule(open)
  open.opened('run_s', {requester: scheduled, fields: {about: bySchedule}})
  const answer = open.step(
    'devices.run.volume',
    {machine, action: 'volume', level: 3},
    {requester: scheduled, run: 'run_s'}
  )
  assert.equal(answer.ok, true, answer.code)
})

test("a scheduled run under a ceiling: a device action on its machine needs the owner's press. On another machine it is unsupported with nothing reserved and no card", () => {
  const h = harness()
  ceilinged(h)
  const mine = h.step('devices.run.timer', timer(), {requester: scheduled, run: 'run_s'})
  assert.deepEqual([mine.ok, mine.needs], [true, 'press'])
  const theirs = h.step('devices.run.timer', timer(other), {requester: scheduled, run: 'run_s'})
  refused(theirs, 'unsupported')
  nothingReserved(theirs)
  assert.equal(theirs.raise, null)
})

// The catalogue's port: the words of one command, and the machines that are shared.
const SAID = {
  'devices.run.timer': 'Set a timer for a minute.',
  'devices.run.launch': 'Open Numbers.',
  'devices.run.volume': 'Turn it to 3.',
  'devices.run.window': 'Put the window left.',
  'devices.run.maps': 'Show the way home.',
  'devices.run.open_url': 'open https://a.example.com/',
  'devices.run.browse': 'browse https://a.example.com/',
  'devices.run.clipboard': 'Copy hello.',
  'devices.run.reminder': 'Remind me to water.',
  'devices.run.ask_ai': 'Ask for a haiku.',
  'notes.draft.new': 'Note that I watered.'
}
const INPUTS = {
  'devices.run.timer': {action: 'timer', seconds: 60},
  'devices.run.launch': {action: 'launch', app: 'Numbers'},
  'devices.run.volume': {action: 'volume', level: 3},
  'devices.run.window': {action: 'window', position: 'left'},
  'devices.run.maps': {action: 'maps', text: 'home'},
  'devices.run.open_url': {action: 'open_url', address: 'https://a.example.com/'},
  'devices.run.browse': {action: 'browse', app: 'Browser', address: 'https://a.example.com/'},
  'devices.run.clipboard': {action: 'clipboard', text: 'hello'},
  'devices.run.reminder': {action: 'reminder', text: 'water'},
  'devices.run.ask_ai': {action: 'ask_ai', text: 'a haiku'},
  'devices.run.shortcut': {action: 'shortcut', name: 'Lights'},
  'devices.run.session': {action: 'session', name: 'work'},
  'notes.draft.new': {title: 'Water', content: 'I watered.'}
}
const inputOf = (action, on = machine) =>
  action.startsWith('devices.') ? {machine: on, ...INPUTS[action]} : INPUTS[action]
const speaking = (shared = new Set()) => ({
  allows: ({machine: on}) => !shared.has(on),
  saysExactly: ({words, action}) => words === SAID[action]
})
const exactActions = ['timer', 'launch', 'volume', 'window', 'maps', 'open_url', 'browse'].map(
  name => 'devices.run.' + name
)
const exactCeiling = {actions: [...exactActions, 'notes.draft.new'], device: machine, task: null, left: []}

// A run that an imported schedule started, whose brief is the words of one command.
function briefed(h, action, {exact = {device: machine}, runFields = {}} = {}) {
  const brief = {...template, input: {...template.input, text: SAID[action]}}
  schedule(h, {template: brief, ceiling: {...exactCeiling, device: machine}, exact})
  h.opened('run_s', {requester: scheduled, words: SAID[action], fields: {about: bySchedule, ...runFields}})
}
const exactHarness = (more = {}) => harness({catalogue: speaking(), ...more})

test('the exact instruction of an imported schedule: each of the seven actions goes without a press, once in a run, also with CALL.review true. A second one, another value, a bridge call, a child run, a run with review and a catalogue without saysExactly need the press', () => {
  const run = (action, more = {}) => ({requester: scheduled, run: 'run_s', ...more})
  for (const action of exactActions) {
    const h = exactHarness()
    briefed(h, action)
    const first = h.step(action, inputOf(action), run(action, {flagged: true}))
    assert.deepEqual([first.ok, first.needs, first.needsApprover, first.raise], [true, 'none', false, null], action)
    const second = h.step(action, inputOf(action), run(action))
    assert.equal(second.needs, 'press', action + ' twice')
  }
  const other_value = exactHarness()
  briefed(other_value, 'devices.run.timer')
  other_value.rows.tables.schedules.sched_1.body.template.input.text = 'Set a timer for an hour.'
  assert.equal(other_value.step('devices.run.timer', inputOf('devices.run.timer'), run()).needs, 'press')
  const child = exactHarness()
  briefed(child, 'devices.run.timer', {runFields: {kind: 'child'}})
  assert.equal(child.step('devices.run.timer', inputOf('devices.run.timer'), run()).needs, 'press')
  const reviewed = exactHarness()
  briefed(reviewed, 'devices.run.timer', {runFields: {review: true}})
  assert.equal(reviewed.step('devices.run.timer', inputOf('devices.run.timer'), run()).needs, 'press')
  const mute = harness({catalogue: {allows: () => true}})
  briefed(mute, 'devices.run.timer')
  assert.equal(mute.step('devices.run.timer', inputOf('devices.run.timer'), run()).needs, 'press')
  const over = exactHarness()
  briefed(over, 'devices.run.timer')
  assert.equal(bridge(over, 'run_s', 'devices.run.timer', inputOf('devices.run.timer')).needs, 'press')
})

test('the exact note of an imported schedule is saved with no card, and every other notes.draft.new under a ceiling gets its card and is not saved before the press', () => {
  const h = exactHarness()
  briefed(h, 'notes.draft.new', {exact: {device: 'coordinator_1'}})
  const first = h.step('notes.draft.new', inputOf('notes.draft.new'), {requester: scheduled, run: 'run_s'})
  assert.deepEqual([first.ok, first.raise, first.admission.review], [true, null, false])
  const second = h.step(
    'notes.draft.new',
    {title: 'Other', content: 'Else.'},
    {requester: scheduled, run: 'run_s', flagged: true}
  )
  assert.deepEqual([second.ok, second.raise.class, second.admission.review], [true, 'save', true])
  const plain = harness()
  ceilinged(plain)
  const drafted = plain.step('notes.draft.new', inputOf('notes.draft.new'), {requester: scheduled, run: 'run_s'})
  assert.deepEqual([drafted.raise.class, drafted.admission.review], ['save', true])
  const called = bridge(plain, 'run_s', 'notes.draft.new', {title: 'By a program', content: 'x'})
  assert.deepEqual([called.raise.class, called.admission.review], ['save', true])
})

// The point that hands an operation over, or that takes its effect.
const at = (h, point, answer, requester, run) =>
  h.gate.check(h.view, {
    point,
    channel: null,
    requester,
    entry: 'start',
    action: null,
    input: null,
    operation: answer.operation,
    run,
    admission: null,
    handoff: null,
    key: null,
    chat: null,
    base: null,
    review: false,
    origin: null,
    ask: null,
    about: null
  })

test('an edit between admit and effect ends the exact instruction: needs_person, and nothing is done', () => {
  const h = exactHarness()
  briefed(h, 'devices.run.timer')
  const answer = h.step('devices.run.timer', inputOf('devices.run.timer'), {requester: scheduled, run: 'run_s'})
  assert.equal(at(h, 'handover', answer, scheduled, 'run_s').ok, true)
  assert.equal(at(h, 'effect', answer, scheduled, 'run_s').ok, true)
  h.rows.tables.schedules.sched_1.body.exact = null
  refused(at(h, 'effect', answer, scheduled, 'run_s'), 'needs_person')
})

// ---------------------------------------------------------------- a workflow under a restriction

const task = on => ({machine: on, provider: 'codex', goal: 'Add the figures.'})
const flowRun = (h, restrictedTo, fields = {}) => {
  h.opened('run_w', {action: 'automations.run', fields: {kind: 'workflow', restrictedTo, ...fields}})
}
const taskStep = (h, on, requester = owner) => h.step('tasks.run', task(on), {requester, run: 'run_w'})

test("a workflow whose step on one machine read an entry that only this machine may read: the next step on another machine waits for the owner's press with a card that has limited, goes on with the result after Approve, and ends the run after Decline with nothing launched", () => {
  const h = harness({routes})
  flowRun(h, [machine])
  const answer = taskStep(h, other)
  assert.deepEqual([answer.ok, answer.needs, answer.raise.card.limited], [true, 'press', [machine]])
  const handoff = h.raise(answer)
  refused(at(h, 'handover', answer, owner, 'run_w'), 'needs_person')
  assert.equal(h.press(handoff).ok, true)
  h.rows.operations.get(answer.operation).admission.review = false
  h.view.answered = () => ({decision: 'approve', pinned: []})
  assert.equal(at(h, 'handover', answer, owner, 'run_w').ok, true)
  h.view.answered = () => null
  const declined = harness({routes})
  flowRun(declined, [machine])
  const asked = taskStep(declined, other)
  const card = declined.raise(asked)
  const no = declined.press(card, 'decline')
  assert.deepEqual([no.ok, no.reservation], [true, null])
  refused(at(declined, 'handover', asked, owner, 'run_w'), 'needs_person')
})

test('the next step on a machine that the restriction names starts with no press, and so does every step of a workflow that read nothing restricted, one started by a schedule too', () => {
  const h = harness()
  flowRun(h, [machine])
  assert.equal(taskStep(h, machine).needs, 'none')
  const free = harness()
  flowRun(free, 'none')
  assert.equal(taskStep(free, other).needs, 'none')
  const timed = harness()
  schedule(timed)
  timed.opened('run_w', {
    requester: scheduled,
    action: 'automations.run',
    fields: {kind: 'workflow', about: bySchedule}
  })
  assert.equal(taskStep(timed, other, scheduled).needs, 'none')
  const restricted = harness({routes})
  flowRun(restricted, [machine], {about: bySchedule})
  schedule(restricted)
  assert.equal(taskStep(restricted, other, scheduled).needs, 'press')
})

test('a restriction that names no machine asks before every later step, and a continue of a step that was approved and then blocked asks no second time', () => {
  const h = harness({routes})
  flowRun(h, [])
  const first = taskStep(h, machine)
  const second = taskStep(h, other)
  assert.deepEqual([first.needs, second.needs], ['press', 'press'])
  const step = {
    index: second.step ?? 0,
    action: 'tasks.run',
    state: 'blocked',
    reason: 'busy',
    operation: second.operation
  }
  h.view.steps = () => [{...step, index: h.rows.operations.get(second.operation).step}]
  h.rows.runs.get('run_w').state = 'blocked'
  const goOn = answered => {
    h.view.answered = () => answered
    return h.gate.check(h.view, {
      point: 'admit',
      channel: {via: 'app', requester: owner, account: {id: account, standing: 'owner'}},
      requester: owner,
      entry: 'continue',
      action: null,
      input: null,
      operation: second.operation,
      run: 'run_w',
      admission: null,
      handoff: null,
      about: null
    })
  }
  const again = goOn(null)
  assert.deepEqual([again.ok, again.needs, again.raise.card.limited], [true, 'press', []])
  const approved = goOn({decision: 'approve'})
  assert.deepEqual([approved.ok, approved.needs, approved.raise], [true, 'none', null])
})

// ---------------------------------------------------------------- the owner's own command

const asking = (h, words, fields = {}, requester = owner) => h.opened('run_a', {requester, words, fields})
const command = (h, action, more = {}) => h.step(action, inputOf(action), {run: 'run_a', ...more})
const free = answer => assert.deepEqual([answer.ok, answer.needs, answer.needsApprover], [true, 'none', false])
const carded = answer => assert.deepEqual([answer.ok, answer.needs, answer.code], [true, 'press', undefined])
const said = (words, fields) => {
  const h = exactHarness()
  asking(h, words, fields)
  return h
}

test("04:197: the owner's 'open <address>' opens with no card, as a step of the turn and as a typed command of the app, and so does an address that stands in a longer request of the owner", () => {
  free(command(said(SAID['devices.run.open_url']), 'devices.run.open_url'))
  free(command(said('Please open https://a.example.com/ for me.'), 'devices.run.open_url'))
  const steered = said('Look for it.')
  steered.rows.texts.set('text_steer', {text: 'It is https://a.example.com/', author: owner.author})
  steered.rows.runs.get('run_a').steers = [{text: 'text_steer'}]
  free(command(steered, 'devices.run.open_url'))
  const h = exactHarness()
  const typed = start(h, {
    requester: owner,
    action: 'devices.run.open_url',
    input: inputOf('devices.run.open_url'),
    about: null
  })
  free(typed)
})

test("an address that the model composed, one from a page, a note or an earlier request, and one that differs from the owner's by a character raise one card", () => {
  for (const words of ['Open the shop.', 'open https://a.example.com/x', 'open https://a.example.co/']) {
    const answer = command(said(words), 'devices.run.open_url')
    carded(answer)
    assert.equal(answer.raise.class, 'approval')
  }
  const page = said('Read it.')
  page.rows.texts.set('text_steer', {
    text: 'https://a.example.com/',
    author: {kind: 'provider', id: 'p', label: 'none'}
  })
  page.rows.runs.get('run_a').steers = [{text: 'text_steer'}]
  carded(command(page, 'devices.run.open_url'))
})

test('launch, timer, volume and window that the model chose run with no card in a turn of the owner, and raise one once text from outside has come in or where the restriction of the run does not name the machine', () => {
  for (const action of ['devices.run.launch', 'devices.run.timer', 'devices.run.volume', 'devices.run.window']) {
    free(command(said('Help me get ready.'), action))
    carded(command(said('Help me get ready.'), action, {flagged: true}))
    carded(command(said('Help me get ready.', {restrictedTo: [other]}), action))
    free(command(said('Help me get ready.', {restrictedTo: [machine]}), action))
  }
})

test("clipboard, reminder and ask_ai run with no card only where the owner's words are that command whole, and a second one in the same run raises a card", () => {
  for (const action of ['devices.run.clipboard', 'devices.run.reminder', 'devices.run.ask_ai']) {
    carded(command(said('Help me get ready.'), action))
    const h = said(SAID[action])
    free(command(h, action, {flagged: true}))
    carded(command(h, action))
  }
})

test('a shared machine, a Shortcut, a tmux session, a run with review, a child run, a schedule, a request that a connection drafted, a connection with the same words and a catalogue without allows raise the card', () => {
  const timer = (h, more) => command(h, 'devices.run.timer', more)
  const shared = harness({catalogue: speaking(new Set([machine]))})
  asking(shared, 'Help.')
  carded(timer(shared))
  for (const action of ['devices.run.shortcut', 'devices.run.session']) {
    const h = harness({catalogue: {...speaking(), saysExactly: () => true}})
    asking(h, 'Run it.')
    carded(command(h, action))
  }
  carded(timer(said('Help.', {review: true})))
  carded(timer(said('Help.', {parent: 'run_p', kind: 'child'})))
  const automated = said('Help.', {about: bySchedule, automation: {id: 'flow_1'}})
  schedule(automated)
  carded(timer(automated))
  const timed = exactHarness()
  schedule(timed)
  asking(timed, 'Help.', {about: bySchedule}, scheduled)
  carded(timer(timed, {requester: scheduled}))
  carded(timer(said('Help.', {draftedBy: {kind: 'connection', id: 'conn_1', label: 'none'}})))
  const mine = exactHarness()
  asking(mine, SAID['devices.run.timer'], {}, agent)
  carded(timer(mine, {requester: agent}))
  const mute = harness()
  asking(mute, 'Help.')
  carded(timer(mute))
})

test('an operation with no card goes through handover and effect, and is needs_person where its machine was shared in between', () => {
  const shared = new Set()
  const h = harness({catalogue: speaking(shared)})
  asking(h, 'Help.')
  const answer = command(h, 'devices.run.timer')
  free(answer)
  assert.equal(at(h, 'handover', answer, owner, 'run_a').ok, true)
  assert.equal(at(h, 'effect', answer, owner, 'run_a').ok, true)
  shared.add(machine)
  refused(at(h, 'handover', answer, owner, 'run_a'), 'needs_person')
  refused(at(h, 'effect', answer, owner, 'run_a'), 'needs_person')
})

// ---------------------------------------------------------------- the card and the handover

test('without one the card is always needed', () => {
  const h = harness()
  put(h, 'automations', itemRow('automation', 'flow_1', {}))
  const answer = h.step('automations.run', {automation: 'flow_1', revision: 1}, {requester: agent})
  assert.equal(answer.needs, 'press')
})

test('the gate at each handover', () => {
  const h = harness({routes})
  flowRun(h, 'none')
  const answer = taskStep(h, other)
  assert.equal(at(h, 'handover', answer, owner, 'run_w').ok, true)
  h.rows.runs.get('run_w').restrictedTo = [machine]
  refused(at(h, 'handover', answer, owner, 'run_w'), 'needs_person')
})

// ---------------------------------------------------------------- a read on a machine

test('a read on a machine is judged like web.read: its operation is reserved, whatever its retry says', () => {
  const h = harness()
  const answer = h.step('browser.read', {machine, tab: 'tab_1', address: 'https://a.example.com/'})
  assert.equal(answer.ok, true, answer.code)
  assert.ok(answer.changes.length > 0)
})
