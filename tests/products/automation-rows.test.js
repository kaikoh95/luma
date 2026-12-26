import assert from 'node:assert/strict'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {command, holdOf} from '../../hub/automation-rows.js'
import {due} from '../../hub/schedule-times.js'

const at = Temporal.Instant.from('2027-01-01T00:00:00Z').epochMilliseconds
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const hour = 3600000
const author = {kind: 'owner', id: 'acct', label: 'none'}
const requester = {
  kind: 'coordinator',
  id: 'm-0',
  account: {id: 'acct', standing: 'owner'},
  constellation: 'c-1',
  workspace: 'ws',
  machine: 'm-0',
  grant: 'none',
  origin: 'none',
  author
}
const drawn = {
  nodes: [
    {id: 'a', kind: 'human', x: 0, y: 0, text: ''},
    {id: 'b', kind: 'luma', x: 0, y: 160, text: ''},
    {id: 'c', kind: 'rectangle', x: 0, y: 320, text: 'Do it', instructions: 'Do the thing'},
    {id: 'd', kind: 'result', x: 0, y: 480, text: ''}
  ],
  edges: [
    {id: 'e1', from: 'a', to: 'b', label: ''},
    {id: 'e2', from: 'b', to: 'c', label: ''},
    {id: 'e3', from: 'c', to: 'd', label: ''}
  ]
}
const timing = {cadence: 'interval', firstAt: iso(at + hour), timeZone: 'UTC', minutes: 60}
const template = {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: 'mac'}}

function world() {
  const tables = {automations: new Map(), schedules: new Map(), goals: new Map(), drafts: new Map()}
  const texts = new Map(),
    settings = new Map(),
    held = new Map(),
    connections = new Map()
  const running = []
  const view = {
    row: (table, id) => tables[table]?.get(id) ?? null,
    rows: table => [...(tables[table]?.values() ?? [])],
    text: id => (texts.has(id) ? {id, text: texts.get(id)} : null),
    setting: name => settings.get(name) ?? null,
    lastHeld: id => held.get(id) ?? null,
    connection: id => connections.get(id) ?? null,
    runsAbout: () => running
  }
  let made = 0
  const run = (action, input, {base = null, when = at, ...rest} = {}) => {
    const answer = command(view, {
      requester,
      account: 'acct',
      action,
      input,
      base,
      at: when,
      newId: () => 'id-' + ++made,
      offered: ['luma.ask'],
      ...rest
    })
    if (answer.ok) {
      tables[answer.row.kind + 's'].set(answer.row.id, answer.row)
      if (answer.marks) {
        const name = 'timing_' + answer.row.id
        texts.set(name, JSON.stringify(answer.marks(texts.has(name) ? JSON.parse(texts.get(name)) : null)))
      }
    }
    return answer
  }
  const change = (row, input, options = {}) =>
    run('schedules.change', {schedule: row.id, ...input}, {base: row.revision, ...options})
  const activate = (row, on, options = {}) =>
    run('workflows.activate', {schedule: row.id, on}, {base: row.revision, ...options})
  const create = (input = {}) => run('schedules.change', {op: 'create', name: 'Plants', timing, template, ...input}).row
  const marks = id => JSON.parse(texts.get('timing_' + id))
  const put = row => tables[row.kind + 's'].set(row.id, row)
  return {view, tables, texts, settings, held, connections, running, run, change, activate, create, marks, put}
}

const save = (world, input, options) => world.run('workflows.save', input, options)

test('the refusals of today for name, prompt, number and stale revision', () => {
  const w = world()
  const no = (answer, code, place) => assert.deepEqual(answer, {ok: false, code, at: place})
  no(save(w, {name: 'x'.repeat(61), prompt: 'Hello'}), 'invalid_input', 'name')
  no(save(w, {name: 'a\u0007', prompt: 'Hello'}), 'invalid_input', 'name')
  no(save(w, {name: 'A', prompt: '  '}), 'invalid_input', 'prompt')
  no(save(w, {name: 'A', prompt: 'x'.repeat(2001)}), 'invalid_input', 'prompt')
  no(save(w, {name: 'A', prompt: 'x'.repeat(601), drawn: JSON.stringify(drawn)}), 'invalid_input', 'prompt')
  no(save(w, {name: 'A', prompt: '', drawn: 'x'}), 'invalid_input', 'drawn')

  const first = save(w, {name: 'Morning', prompt: 'Hello'}).row
  assert.equal(first.revision, 1)
  no(save(w, {name: 'morning', prompt: 'Other'}), 'invalid_input', 'name')
  no(save(w, {automation: first.id, name: 'Morning', prompt: 'New'}, {base: 2}), 'stale_revision', 'base')
  no(save(w, {automation: 'nobody', prompt: 'New'}, {base: 1}), 'not_found', 'automation')
  assert.equal(save(w, {automation: first.id, name: 'Morning', prompt: 'New'}, {base: 1}).row.revision, 2)

  // A drawing is not replaced by words alone.
  const picture = save(w, {name: 'Picture', prompt: '', drawn: JSON.stringify(drawn)}).row
  assert.equal(picture.body.mode, 'drawn')
  no(save(w, {automation: picture.id, prompt: 'Words', drawn: null}, {base: 1}), 'invalid_input', 'drawn')
  const renamed = save(w, {automation: picture.id, name: 'Still a picture'}, {base: 1}).row
  assert.deepEqual(renamed.body.drawn, picture.body.drawn)
})

test('the times of a schedule are judged by the limits of today', () => {
  const w = world()
  const make = change => w.run('schedules.change', {op: 'create', name: 'T', timing: {...timing, ...change}, template})
  for (const wrong of [{cadence: 'hourly'}, {firstAt: iso(at)}, {minutes: 4}, {minutes: 10081}, {timeZone: 'No/Where'}])
    assert.deepEqual(make(wrong), {ok: false, code: 'invalid_input', at: 'timing'})
  assert.deepEqual(make({cadence: 'daily'}).row.body.timing.minutes, null)
})

test('the fields of a new schedule: time zone, recurrence, missed-run policy and overlap rule', () => {
  const w = world()
  const {body} = w.create({missed: 'skip'})
  assert.deepEqual(body.timing, timing)
  assert.equal(body.missed, 'skip')
  assert.equal(body.overlap, 'skip')
  assert.equal(body.status, 'paused')
  assert.equal(body.consent, null)
  assert.equal(body.ceiling, null)
  assert.equal(body.exact, null)
  assert.equal(body.requester.kind, 'coordinator')
  assert.deepEqual(body.reviewed, {by: body.requester, at, line: 'first', holds: [], automation: null})
})

test('a change of timing, template, automation or provider ends the consent. A tick does not', () => {
  const w = world()
  const flow = save(w, {name: 'Flow', prompt: 'Hello'}).row
  const other = save(w, {name: 'Other', prompt: 'Hello'}).row
  const run = id => ({action: 'automations.run', input: {automation: id, revision: null, input: []}})
  for (const input of [
    {timing: {...timing, minutes: 90}},
    {template: {...template, input: {...template.input, text: 'Other words'}}},
    {template: run(other.id)},
    {template: {...template, pin: {provider: 'p', machine: 'mac'}}}
  ]) {
    const row = w.activate(w.create({template: run(flow.id)}), true).row
    assert.ok(row.body.consent)
    const edited = w.change(row, {op: 'edit', ...input}).row
    assert.equal(edited.body.consent, null, JSON.stringify(input))
    assert.equal(edited.body.status, 'paused')
  }
  const row = w.activate(w.create(), true).row
  const marks = w.marks(row.id)
  w.texts.set('timing_' + row.id, JSON.stringify({...marks, last: iso(at + hour)}))
  assert.equal(holdOf(w.view, row, {now: at, offered: ['luma.ask']}), null)
  assert.deepEqual(w.change(row, {op: 'edit', missed: 'skip'}).row.body.consent, row.body.consent)
})

test('a review that names another hold than the present one: stale_revision. activate with a hold but consent: stale_revision. A review makes a schedule active again that the hold had paused', () => {
  const w = world()
  let row = w.activate(w.create(), true).row
  w.settings.set('restored', {line: 'second'})
  assert.equal(holdOf(w.view, row, {now: at}), 'restored')
  assert.deepEqual(w.activate(row, true), {ok: false, code: 'stale_revision', at: 'hold'})
  assert.deepEqual(w.change(row, {op: 'review', hold: 'machine_removed'}), {
    ok: false,
    code: 'stale_revision',
    at: 'hold'
  })
  row = w.change(row, {op: 'hold', reason: 'restored'}).row
  assert.equal(row.body.status, 'paused')
  row = w.change(row, {op: 'review', hold: 'restored'}).row
  assert.equal(row.body.status, 'active')
  assert.equal(row.body.reason, null)
  assert.equal(row.body.reviewed.line, 'second')
  // Consent alone is for activate.
  const fresh = w.create()
  assert.equal(holdOf(w.view, fresh, {now: at}), 'consent')
  assert.deepEqual(w.change(fresh, {op: 'review', hold: 'consent'}), {ok: false, code: 'invalid_input', at: 'hold'})
  assert.equal(w.activate(fresh, true).ok, true)
})

test('op review writes in holds the word that it names, each of connection_ended, connection_paused and machine_removed that does not stand then, and automation_deleted where the review before had it. A second hold is then still given', () => {
  const w = world()
  const flow = save(w, {name: 'Flow', prompt: 'Hello'}).row
  const row = w.create({
    template: {action: 'automations.run', input: {automation: flow.id, revision: null, input: []}}
  })
  w.put({...flow, status: 'deleted'})
  const all = w.change(row, {op: 'review', hold: 'automation_deleted'}).row
  assert.deepEqual(all.body.reviewed.holds, [
    'automation_deleted',
    'connection_ended',
    'connection_paused',
    'machine_removed'
  ])

  const drafted = {...all, draftedBy: {kind: 'connection', id: 'conn', label: 'none'}}
  w.put(drafted)
  w.held.set('conn', at + 1)
  w.connections.set('conn', {base: 'ended'})
  w.settings.set('restored', {line: 'second'})
  const reviewed = w.change(drafted, {op: 'review', hold: 'restored'}, {when: at + 2}).row
  assert.deepEqual(reviewed.body.reviewed.holds, [
    'restored',
    'connection_paused',
    'machine_removed',
    'automation_deleted'
  ])
  assert.equal(holdOf(w.view, reviewed, {now: at + 2}), 'connection_ended')
})

test('op review writes reviewed.automation anew only where it names automation_changed, and else keeps the one of before. An edit that names another workflow takes automation_deleted out of holds', () => {
  const w = world()
  const flow = save(w, {name: 'Flow', prompt: 'Hello'}).row
  const other = save(w, {name: 'Other', prompt: 'Hello'}).row
  const uses = id => ({action: 'automations.run', input: {automation: id, revision: null, input: []}})
  let row = w.create({template: uses(flow.id)})
  save(w, {automation: flow.id, name: 'Flow', prompt: 'Changed'}, {base: 1})
  row = w.change(row, {op: 'review', hold: 'automation_changed'}).row
  assert.equal(row.body.reviewed.automation.revision, 2)
  assert.equal(row.body.automation.revision, 1)

  w.settings.set('restored', {line: 'second'})
  const kept = w.change(row, {op: 'review', hold: 'restored'}).row
  assert.deepEqual(kept.body.reviewed.automation, row.body.reviewed.automation)

  w.put({...w.view.row('automations', flow.id), status: 'deleted'})
  row = w.change(kept, {op: 'review', hold: 'automation_deleted'}).row
  assert.ok(row.body.reviewed.holds.includes('automation_deleted'))
  row = w.change(row, {op: 'edit', template: uses(other.id)}).row
  assert.ok(!row.body.reviewed.holds.includes('automation_deleted'))
  assert.ok(row.body.reviewed.holds.length > 0)
})

test('an edit, a review and a pause keep the ceiling, also while a run goes on, and activate with on true alone takes it away, on an active schedule too', () => {
  const w = world()
  const ceiling = {actions: ['files.read'], device: null, task: null, left: []}
  const imported = over => {
    const row = w.create()
    w.put({...row, body: {...row.body, ceiling, ...over}})
    return w.view.row('schedules', row.id)
  }
  w.running.push('run_1')
  let row = imported()
  row = w.change(row, {op: 'edit', missed: 'skip'}).row
  w.settings.set('restored', {line: 'second'})
  row = w.change(row, {op: 'review', hold: 'restored'}).row
  row = w.activate(row, false).row
  assert.deepEqual(row.body.ceiling, ceiling)
  assert.equal(w.activate(row, true).row.body.ceiling, null)

  const active = imported({status: 'active'})
  assert.equal(w.activate(active, true).row.body.ceiling, null)
})

test('every op edit sets exact to null, also of the name or the time alone, and create never sets it. A review, a pause and activate keep it', () => {
  const w = world()
  assert.equal(w.create({exact: {device: 'mac'}}).body.exact, null)
  const exact = {device: 'mac'}
  const imported = () => {
    const row = w.create()
    w.put({...row, body: {...row.body, exact}})
    return w.view.row('schedules', row.id)
  }
  assert.equal(w.change(imported(), {op: 'edit', name: 'Other name'}).row.body.exact, null)
  assert.equal(w.change(imported(), {op: 'edit', timing: {...timing, minutes: 90}}).row.body.exact, null)
  let row = imported()
  w.settings.set('restored', {line: 'second'})
  row = w.change(row, {op: 'review', hold: 'restored'}).row
  row = w.activate(row, false).row
  row = w.activate(row, true).row
  assert.deepEqual(row.body.exact, exact)
})

test('a pause over two slots and an activation: neither slot runs and neither is missed. An activation of a schedule that is active already moves no bound', () => {
  const w = world()
  let row = w.activate(w.create(), true).row
  assert.equal(w.marks(row.id).from, iso(at))
  row = w.activate(row, false, {when: at + hour / 2}).row
  const later = at + 2.5 * hour
  row = w.activate(row, true, {when: later}).row
  const marks = w.marks(row.id)
  assert.equal(marks.from, iso(later))
  // The keeper takes the greater of last and from as the bound of due.
  assert.equal(due(row.body.timing, {...marks, last: marks.from}, later, 'latest', row.id), null)
  assert.deepEqual(due(row.body.timing, {...marks, last: marks.from}, at + 3 * hour, 'latest', row.id).missed, [])
  w.activate(row, true, {when: later + 60000})
  assert.equal(w.marks(row.id).from, iso(later))
})

test('an activation of a schedule with no slot left is invalid_input at timing and changes nothing', () => {
  const w = world()
  const row = w.create({timing: {...timing, cadence: 'once'}})
  assert.deepEqual(w.activate(row, true, {when: at + 2 * hour}), {ok: false, code: 'invalid_input', at: 'timing'})
})

test('a skipped slot goes into the cancelled slots and unskip takes it out, with no new revision', () => {
  const w = world()
  const row = w.activate(w.create(), true).row
  const slot = iso(at + 2 * hour)
  const skipped = w.change(row, {op: 'skip', slot}).row
  assert.equal(skipped.revision, row.revision)
  assert.deepEqual(w.marks(row.id).cancelled, [slot])
  assert.equal(w.change(row, {op: 'skip', slot: iso(at + 2.5 * hour)}).ok, false)
  w.change(row, {op: 'unskip', slot})
  assert.deepEqual(w.marks(row.id).cancelled, [])
})

test('a saved draft has the owner as author and the connection that wrote it as draftedBy, and the next save keeps it', () => {
  const w = world()
  const connection = {kind: 'connection', id: 'conn', label: 'mine'}
  w.tables.drafts.set('draft-1', {
    kind: 'draft',
    id: 'draft-1',
    account: 'acct',
    author: connection,
    draftedBy: null,
    status: 'known',
    body: {
      automation: 'new',
      base: null,
      name: 'Drafted',
      steps: [{title: 'Look', instructions: 'Look around', machine: 'mac', provider: 'codex'}],
      expires: at + hour
    }
  })
  const {row} = save(w, {draft: 'draft-1'})
  assert.equal(row.title, 'Drafted')
  assert.equal(row.body.mode, 'drawn')
  assert.deepEqual(row.author, author)
  assert.deepEqual(row.draftedBy, connection)
  const next = save(w, {automation: row.id, name: 'Drafted', prompt: 'x', drawn: null}, {base: 1})
  assert.deepEqual(next, {ok: false, code: 'invalid_input', at: 'drawn'})
  const again = save(
    w,
    {automation: row.id, name: 'Drafted', prompt: '', drawn: JSON.stringify(row.body.drawn)},
    {base: 1}
  )
  assert.deepEqual(again.row.draftedBy, connection)
  assert.deepEqual(save(w, {draft: 'draft-1'}, {when: at + 2 * hour}), {ok: false, code: 'expired', at: 'draft'})
})

test('a removed workflow, schedule or goal is a tombstone that keeps its body', () => {
  const w = world()
  const flow = save(w, {name: 'Flow', prompt: 'Hello'}).row
  const gone = save(w, {automation: flow.id, remove: true}, {base: 1}).row
  assert.equal(gone.status, 'deleted')
  assert.deepEqual(gone.body, flow.body)
  assert.equal(w.change(w.create(), {op: 'remove'}).row.status, 'deleted')
  const goal = w.run('goals.change', {op: 'create', brief: 'Tidy'}).row
  assert.equal(w.run('goals.change', {goal: goal.id, op: 'remove'}, {base: 1}).row.status, 'deleted')
})

test('a goal goes from planned to active, stopped and accepted, and a resume raises its attempt', () => {
  const w = world()
  let row = w.run('goals.change', {op: 'create', brief: 'Tidy the shed', evidence: 'A photo'}).row
  const step = input => {
    const answer = w.run('goals.change', {goal: row.id, ...input}, {base: row.revision})
    if (answer.ok) row = answer.row
    return answer
  }
  assert.equal(row.body.status, 'planned')
  assert.equal(row.body.attempt, 1)
  assert.ok(row.body.chat)
  assert.equal(step({op: 'start'}).row.body.status, 'active')
  assert.equal(step({op: 'stop'}).row.body.status, 'stopped')
  assert.equal(step({op: 'resume'}).row.body.attempt, 2)
  assert.equal(step({op: 'accept'}).row.body.status, 'accepted')
  assert.equal(step({op: 'cancel'}).ok, false)
})

test('a schedule without a name, with one of 61 characters or with a control character is invalid_input at name, the name is the title of the row, and an edit of the name alone keeps the consent', () => {
  const w = world()
  for (const name of [undefined, ' ', 'x'.repeat(61), 'a\u0007'])
    assert.deepEqual(w.run('schedules.change', {op: 'create', name, timing, template}), {
      ok: false,
      code: 'invalid_input',
      at: 'name'
    })
  const row = w.activate(w.create({name: ' Morning '}), true).row
  assert.equal(row.title, 'Morning')
  w.create({name: 'Morning'})
  const renamed = w.change(row, {op: 'edit', name: 'Evening'}).row
  assert.equal(renamed.title, 'Evening')
  assert.deepEqual(renamed.body.consent, row.body.consent)
})

test('activate with on true without offered throws for a schedule that is not classic, and works for a classic one', () => {
  const w = world()
  const row = w.create()
  assert.throws(() => w.activate(row, true, {offered: undefined}), TypeError)
  const classic = {...row, body: {...row.body, template: {action: 'classic', today: {}}}}
  w.put(classic)
  const active = w.activate(classic, true, {offered: undefined}).row
  assert.equal(active.body.status, 'active')
  assert.equal(active.body.consent.grant, null)
})

test('an edit of a classic schedule changes its name, and its command cannot be changed', () => {
  const w = world()
  const row = w.create()
  const command = {action: 'classic', today: {brief: 'Old'}}
  const classic = {...row, body: {...row.body, template: command}}
  w.put(classic)
  const renamed = w.change(classic, {op: 'edit', name: 'Evening'}).row
  assert.equal(renamed.title, 'Evening')
  assert.deepEqual(renamed.body.template, command)
  assert.equal(w.change(renamed, {op: 'edit', template}).ok, false)
})

test('a review of restored moves a slot that was under way into the history as missed', () => {
  const w = world()
  const row = w.activate(w.create(), true).row
  const pending = {occurrence: 'occ_x', slot: iso(at + hour)}
  w.texts.set('timing_' + row.id, JSON.stringify({...w.marks(row.id), pending}))
  w.settings.set('restored', {line: 'second'})
  w.change(row, {op: 'review', hold: 'restored'}, {when: at + 2 * hour})
  assert.equal(w.marks(row.id).pending, null)
  assert.deepEqual(w.marks(row.id).history, [
    {...pending, at: iso(at + 2 * hour), operation: null, what: 'missed', code: null}
  ])
})

test('accept beside a run of the goal that goes on is limit_reached, and every op on a status that it is not for is invalid_input at op', () => {
  const w = world()
  const allowed = {
    planned: ['edit', 'cancel', 'start', 'review'],
    active: ['edit', 'stop', 'accept', 'cancel', 'resume', 'review'],
    stopped: ['edit', 'accept', 'cancel', 'resume', 'review'],
    accepted: [],
    cancelled: []
  }
  const goal = w.run('goals.change', {op: 'create', brief: 'Tidy'}).row
  const at = (status, input) => {
    w.put({...goal, body: {...goal.body, status}})
    return w.run('goals.change', {goal: goal.id, ...input}, {base: 1})
  }
  for (const [status, ops] of Object.entries(allowed)) {
    for (const op of ['edit', 'stop', 'accept', 'cancel', 'start', 'resume', 'review']) {
      const answer = at(status, {op, hold: 'restored'})
      assert.equal(answer.at === 'op', !ops.includes(op), status + ' ' + op)
      if (op === 'edit' && answer.ok) assert.equal(answer.row.body.status, status)
    }
    assert.equal(at(status, {op: 'remove'}).row.status, 'deleted')
  }
  w.running.push('run_1')
  w.view.run = () => ({state: 'running'})
  assert.deepEqual(at('active', {op: 'accept'}), {ok: false, code: 'limit_reached', at: 'goal'})
  w.view.run = () => ({state: 'done'})
  assert.equal(at('active', {op: 'accept'}).row.body.status, 'accepted')
})

test('the precheck of a drawing that is refused answers the node in at', () => {
  const w = world()
  const no = (answer, place) => assert.deepEqual(answer, {ok: false, code: 'invalid_input', at: place})
  const without = id => ({
    nodes: drawn.nodes.filter(node => node.id !== id),
    edges: drawn.edges.filter(edge => edge.from !== id && edge.to !== id)
  })
  // No Result at the end: the last step of the path.
  no(save(w, {name: 'A', drawn: JSON.stringify(without('d'))}), 'c')
  // No Luma after the person: the step that stands there.
  const direct = without('b')
  direct.edges.push({id: 'e9', from: 'a', to: 'c', label: ''})
  no(save(w, {name: 'A', drawn: JSON.stringify(direct)}), 'c')
  // A person's step whose words are over the bound, which the plan of the drawing takes.
  const asked = structuredClone(drawn)
  asked.nodes.splice(3, 0, {id: 'q', kind: 'human', x: 0, y: 400, text: 'x'.repeat(400), instructions: 'u'.repeat(400)})
  asked.edges = [...asked.edges.slice(0, 2), {id: 'e3', from: 'c', to: 'q', label: 'y'.repeat(80)}]
  asked.edges[2].instructions = 'z'.repeat(400)
  asked.edges.push({id: 'e4', from: 'q', to: 'p', label: 'w'.repeat(80), instructions: 'v'.repeat(400)})
  asked.nodes.splice(4, 0, {id: 'p', kind: 'phase', x: 0, y: 440, text: 'Go on'})
  asked.edges.push({id: 'e5', from: 'p', to: 'd', label: ''})
  no(save(w, {name: 'A', drawn: JSON.stringify(asked)}), 'q')
  // What names no node: text that is no drawing, and a drawing that is too large to send.
  no(save(w, {name: 'A', drawn: '{'}), 'drawn')
  no(save(w, {name: 'A', drawn: ' '.repeat(60_001)}), 'drawn')
  assert.equal(w.view.rows('automations').length, 0)
})

test("another person's change of a schedule or a running goal waits for the owner", () => {
  const w = world()
  const row = w.create()
  const active = w.activate(row, true).row
  assert.ok(active.body.consent)
  const edited = w.change(active, {op: 'edit', missed: 'skip'}, {unproven: true}).row
  assert.deepEqual([edited.body.status, edited.body.consent], ['paused', null])

  const goal = w.run('goals.change', {op: 'create', brief: 'Tidy'}).row
  const started = w.run('goals.change', {goal: goal.id, op: 'start'}, {base: goal.revision}).row
  const changed = w.run(
    'goals.change',
    {goal: goal.id, op: 'edit', brief: 'Tidy more'},
    {
      base: started.revision,
      unproven: true
    }
  )
  assert.equal(changed.row.body.status, 'stopped')
})
