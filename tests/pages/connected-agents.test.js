import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mount, rowsOn} from '../../web/connected-agents.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const row = (more = {}) => ({
  connection: 'conn_a',
  label: 'claude',
  reported: null,
  machine: {id: 'm1', name: 'Desk Mac'},
  door: 'local',
  state: 'active',
  code: null,
  holds: [],
  access: ['Check and stop its own requests'],
  scopes: [],
  limits: null,
  revision: 3,
  route: null,
  lastUse: null,
  waiting: 0,
  running: 0,
  hits: [],
  tools: 'current',
  reached: true,
  newActions: [],
  lines: null,
  approved: null,
  standing: [],
  told: true,
  away: null,
  ...more
})
const agents = (more = {}) => ({
  setting: true,
  signedIn: true,
  machines: [{id: 'm1', name: 'Desk Mac', here: true, union: []}],
  offers: [],
  rows: [row()],
  sentences: [],
  standings: [
    {name: 'reasoning_start', words: 'Ask a provider'},
    {name: 'own_note_save', words: 'Save notes that it drafted itself'}
  ],
  portal: true,
  hosted: null,
  ...more
})
const report = {
  connection: 'conn_a',
  label: 'claude',
  state: 'active',
  stopped: [],
  withdrawn: [],
  delivered: [],
  spent: {calls: 0, input: 0, output: 0},
  drafts: [],
  goals: [],
  schedules: []
}

// A page over a hub that answers each entry from `answers`, a value or a function of the input.
async function world({surface = 'app', answers = {}, record = null, seed = {}} = {}) {
  const document = fakeDocument({markup: true})
  const host = document.createElement('div')
  document.body.append(host)
  const calls = []
  const engine = {
    async call(entry, input) {
      calls.push([entry, input])
      const answer = answers[entry]
      const value = typeof answer === 'function' ? answer(input) : answer
      if (value === undefined || value instanceof Error)
        throw value ?? Object.assign(Error(entry), {code: 'unreachable'})
      return value
    }
  }
  const time = scripted({at: 1_000_000})
  const SHELL = {surface, engine, scope: () => 'one', online: () => true}
  const page = mount(host, SHELL, {clock: time, record, ...seed})
  await flush()
  const press = async name => {
    host.querySelector(`[data-action="${name}"]`).click()
    await flush()
  }
  return {host, calls, page, press, time, sent: entry => calls.filter(call => call[0] === entry).map(call => call[1])}
}

test('each connection stands on exactly one page: local, hosted and those of a machine that is gone on the coordinator', () => {
  const on = (connection, id, door) => row({connection, door, machine: {id, name: id}})
  const data = agents({
    machines: [
      {id: 'm1', name: 'Desk Mac', here: true, union: []},
      {id: 'm2', name: 'Studio', here: false, union: []}
    ],
    rows: [
      on('local', 'kais-desk.local', 'local'),
      on('paired', 'm2', 'paired'),
      on('hosted', null, 'hosted'),
      on('orphan', 'gone', 'paired')
    ]
  })
  const ids = page => rowsOn(data, page).map(one => one.connection)
  assert.deepEqual(ids({machine: 'mac', main: true}), ['local', 'hosted', 'orphan'])
  assert.deepEqual(ids({machine: 'm2', main: false}), ['paired'])
})

test('the page of another machine without connections says how its command comes', async t => {
  const list = agents({add: {claude: 'x', codex: 'y'}, rows: []})
  const w = await world({answers: {'agents.list': list}, seed: {machine: 'm2', main: false}})
  t.after(() => w.page.dispose())
  assert.match(w.host.textContent, /Connect an agent first\. Its command then stands here\./)
  assert.equal(w.host.querySelector('[data-action="off"]'), null)
})

test('a standing grant is given singly by its own button, and asking a provider has a sentence and no button', async t => {
  const done = {id: 'press_1', kind: 'change', state: 'done', waits: [], code: null, approve: null, value: {}}
  const w = await world({answers: {'agents.list': agents(), 'agents.stand': done}})
  t.after(() => w.page.dispose())
  await w.press('change')
  assert.equal(w.host.querySelector('[data-action="stand-reasoning_start"]'), null)
  assert.match(w.host.textContent, /Ask a provider: press Always allow on its request\./)
  await w.press('stand-own_note_save')
  assert.deepEqual(w.sent('agents.stand'), [{connection: 'conn_a', revision: 3, name: 'own_note_save', covers: {}}])
})

test('Take back sends agents.unstand at once and shows the report', async t => {
  const standing = [
    {id: 'stand_1', name: 'web_address', words: 'Read addresses on example.com', until: null, effect: 'now'}
  ]
  const w = await world({
    answers: {'agents.list': agents({rows: [row({standing})]}), 'agents.unstand': {report}}
  })
  t.after(() => w.page.dispose())
  assert.match(w.host.textContent, /Without a press: Read addresses on example\.com/)
  await w.press('change')
  await w.press('unstand-stand_1')
  assert.deepEqual(w.sent('agents.unstand'), [{connection: 'conn_a', revision: 3, grant: 'stand_1'}])
  assert.match(w.host.textContent, /claude is active\./)
})

test('the portal while the computer is off lists the handles of its record, and a disconnect says it has not arrived until it is applied', async t => {
  const state = {
    workspaces: [{workspace: 'ws_1', epoch: 1, live: [{connection: 'conn_a', door: 'local'}], pending: [], applied: []}]
  }
  const asked = []
  const record = {
    state: async () => structuredClone(state),
    async disconnect(workspace, connection) {
      asked.push([workspace, connection])
      state.workspaces[0].pending.push({id: 'p1', connection, to: 'ended', at: 0})
      return {ok: true, id: 'p1'}
    }
  }
  const w = await world({surface: 'portal', record})
  t.after(() => w.page.dispose())
  assert.match(w.host.textContent, /Names are known only to your computer\./)
  assert.match(w.host.textContent, /A program on that computer · conn_a/)
  await w.press('disconnect')
  assert.deepEqual(asked, [['ws_1', 'conn_a']])
  assert.match(w.host.textContent, /This has not reached the computer\. The agent there can still act\./)
  assert.equal(w.host.querySelector('[data-action="disconnect"]'), null)
  state.workspaces[0] = {
    ...state.workspaces[0],
    live: [],
    pending: [],
    applied: [{id: 'p1', connection: 'conn_a', at: 1}]
  }
  await w.time.advance(3000)
  await flush()
  assert.match(w.host.textContent, /Done/)
})

test('the hosted part and the time without the portal are drawn only where the hub offers them', async t => {
  const bare = await world({answers: {'agents.list': agents({portal: false})}})
  t.after(() => bare.page.dispose())
  await bare.press('change')
  assert.equal(bare.host.querySelector('[data-action="hosted-end"]'), null)
  assert.equal(bare.host.querySelector('[data-action="away"]'), null)

  const w = await world({
    answers: {'agents.list': agents({hosted: {on: true}}), 'agents.away': {report}, 'agents.hosted.end': {reports: []}}
  })
  t.after(() => w.page.dispose())
  await w.press('hosted-end')
  assert.deepEqual(w.sent('agents.hosted.end'), [{}])
  await w.press('change')
  const pick = w.host.querySelector('[data-action="away"]')
  pick.value = '900000'
  pick.dispatch('change')
  await flush()
  assert.deepEqual(w.sent('agents.away'), [{connection: 'conn_a', revision: 3, after: 900000}])
})
