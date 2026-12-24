// Contract 5.6, 4: the rows and the words of the connections, and how long the row of an ended one stays in the list.
import assert from 'node:assert/strict'
import test from 'node:test'
import {homeTag} from '../../hub/connector-carried.js'
import {agentRows, grantLines} from '../../hub/connector-rows.js'
import {digestOf} from '../../hub/connector-standing.js'
import {connection} from '../support/journal-entries.js'

const day = 86400000
const now = 1_800_000_000_000

// The list as the page gets it, over one ended connection that was approved and last used 100 days ago.
function listed({endedAt, at}) {
  const used = now - 100 * day
  const record = connection({base: 'ended', approved: {by: 'acct-1', at: used, surface: 'app'}})
  const view = {
    activity: () => [{at: used, kind: 'effect', row: {connection: record.id}}],
    connections: () => [record],
    lastHeld: id => (id === record.id ? endedAt : null),
    waiting: () => [],
    running: () => []
  }
  const access = {
    stateOf: () => ({state: 'ended', code: null}),
    settings: () => ({connections: true}),
    union: () => null
  }
  const {rows} = agentRows({
    view,
    access,
    now: at,
    machines: [{id: 'm-0', name: 'Mac', here: true}],
    served: {},
    seen: {},
    live: {},
    launcher: () => ({node: 'node', script: 'luma.js'}),
    gates: {sentences: () => []},
    signedIn: true
  })
  return rows.map(row => row.connection)
}

test('an ended connection that was approved and last used 100 days ago stays for 30 days from the end by view.lastHeld, and goes after them. Where lastHeld gives null the later of approval and last use counts', () => {
  assert.deepEqual(listed({endedAt: now, at: now}), ['conn_a'])
  assert.deepEqual(listed({endedAt: now, at: now + 30 * day}), ['conn_a'])
  assert.deepEqual(listed({endedAt: now, at: now + 30 * day + 1}), [])
  // No end in the journal: 100 days after the last sign of it the row is gone, and 30 days after that sign it stood.
  assert.deepEqual(listed({endedAt: null, at: now}), [])
  assert.deepEqual(listed({endedAt: null, at: now - 70 * day}), ['conn_a'])
})

// From part 5i on: paired machines, their lines and the standing grants (Contracts 5.24, 1 and 5.25, SEEN).
const owner = '11111111-1111-4111-8111-111111111111',
  mac = '22222222-2222-4222-8222-222222222222'
const machines = [
  {id: 'm-0', name: 'Mac', here: true, system: 'mac'},
  {id: 'dev_1', name: 'Studio', here: false, system: 'mac'},
  {id: 'dev_2', name: 'Studio', here: false, system: 'windows'}
]
const paired = (id, device, more = {}) => connection({id, door: 'paired', device, label: 'claude', ...more})

// A standing grant as the hub records it, with the digest that fits.
function standing(id, name, covers) {
  const given = {by: owner, at: now - day, surface: 'app'}
  const grant = {id: 'stand_' + String(id).repeat(22), connection: 'conn_a', covers, given}
  return {...grant, digest: digestOf(grant.id, grant.connection, name, covers, given)}
}
const withGrants = more =>
  connection({
    switches: {
      version: 2,
      reasoning_start: 'press',
      task_and_workflow_start: 'press',
      device_action: {
        value: 'standing',
        grants: [
          standing(1, 'device_action', {machine: mac, actions: ['timer'], until: now + day}),
          standing(2, 'device_action', {machine: mac, actions: ['volume'], until: now - 1})
        ]
      },
      own_note_save: 'press',
      web_address: {value: 'standing', grants: [standing(3, 'web_address', {host: 'example.com'})]}
    },
    ...more
  })

const rowsOf = (records, more = {}) =>
  agentRows({
    view: {
      activity: () => [],
      connections: () => records,
      lastHeld: () => null,
      waiting: () => [],
      running: () => []
    },
    access: {
      stateOf: (view, id) => ({state: records.find(record => record.id === id).base, code: null}),
      settings: () => ({connections: true}),
      union: () => null
    },
    now,
    machines,
    served: {},
    seen: {},
    live: {},
    launcher: () => ({node: '/here/node', script: '/here/luma-mcp.js'}),
    gates: {sentences: () => []},
    signedIn: true,
    ...more
  }).rows

test('the same label on two machines with one name: two rows, told apart by ID', () => {
  const rows = rowsOf([paired('conn_a', 'dev_1'), paired('conn_b', 'dev_2')])
  assert.deepEqual(
    rows.map(row => [row.connection, row.label, row.machine]),
    [
      ['conn_a', 'claude', {id: 'dev_1', name: 'Studio'}],
      ['conn_b', 'claude', {id: 'dev_2', name: 'Studio'}]
    ]
  )
})

test('the copied line of a paired machine has the tag, and that of the coordinator has none', () => {
  const tag = homeTag('c-1')
  assert.match(tag, /^[0-9a-f]{8}$/)
  const [here, far, windows, ended, hosted] = rowsOf([
    connection({label: 'claude'}),
    paired('conn_b', 'dev_1'),
    paired('conn_c', 'dev_2'),
    paired('conn_d', 'dev_1', {base: 'ended', approved: {by: 'acct-1', at: now, surface: 'app'}}),
    connection({id: 'conn_e', door: 'hosted'})
  ]).map(row => row.lines)

  assert.equal(here.claude, "claude mcp add --scope user luma -- '/here/node' '/here/luma-mcp.js' '--as' 'claude'")
  assert.equal(Object.hasOwn(here, 'note'), false)
  assert.equal(JSON.stringify(here).includes(tag), false)

  // The usual places of that system, the label with the tag, and the words that say where the exact line is.
  const app = '/Applications/Luma.app/Contents/Resources'
  assert.equal(
    far.claude,
    `claude mcp add --scope user luma -- '${app}/node' '${app}/hub/luma-mcp.js' '--as' 'claude.${tag}'`
  )
  assert.deepEqual(JSON.parse(far.gemini).mcpServers.luma.args, [`${app}/hub/luma-mcp.js`, '--as', `claude.${tag}`])
  assert.equal(far.note, 'Luma on that computer shows the exact line')
  assert.deepEqual(JSON.parse(windows.other).args.slice(1), ['--as', `claude.${tag}`])
  assert.match(JSON.parse(windows.other).command, /node\.exe$/)
  assert.equal(JSON.stringify(far).includes('/here/'), false)
  assert.equal(ended, null)
  assert.equal(hosted, null)
})

test('the lines name every standing grant, who can use it and, for a paired machine, what a program with its link file can do', () => {
  const known = [...machines, {id: mac, name: 'Mini', here: false, system: 'mac'}]
  const of = record => grantLines(record, {machines: known, gates: {sentences: () => ['A note.']}, union: null})
  const texts = (lines, label) => lines.filter(line => line.label === label).map(line => line.text)

  const plain = of(connection())
  assert.deepEqual(texts(plain, 'Without a press'), [])
  assert.deepEqual(texts(plain, 'Who can use it'), ['Every program of this user on this computer can use this access.'])
  assert.deepEqual(texts(plain, 'Link file'), [])

  const lines = of(withGrants({door: 'paired', device: 'dev_1'}))
  assert.deepEqual(texts(lines, 'Without a press'), [
    'Start a timer on Mini, until 2027-01-16',
    'Set the volume on Mini, until 2027-01-15',
    'Read addresses on example.com'
  ])
  assert.deepEqual(texts(lines, 'Who can use it'), [
    'Every program of this user on this computer can use this access.',
    'Every program of this user that can use this label can use it too.'
  ])
  assert.deepEqual(texts(lines, 'Link file'), [
    'A program that holds the link file of that computer can use every label there, and everything that computer may do in Luma.'
  ])
  // What the grant steps showed before stands first and in its order, and the grants stand behind it.
  assert.deepEqual(
    lines.map(line => line.label),
    [
      'Label',
      'Machine',
      'Door',
      'Access',
      'Limits',
      'Who can use it',
      'What it reads',
      'Without Luma',
      'Link file',
      'Note',
      'Without a press',
      'Without a press',
      'Without a press',
      'Who can use it'
    ]
  )

  // The row lists each in words, with its end where it has one, and says which no longer counts.
  const [row] = rowsOf([withGrants()], {machines: known})
  assert.deepEqual(
    row.standing.map(grant => [grant.name, grant.words, grant.until, grant.effect]),
    [
      ['device_action', texts(lines, 'Without a press')[0], now + day, 'now'],
      ['device_action', texts(lines, 'Without a press')[1], now - 1, 'ended'],
      ['web_address', 'Read addresses on example.com', null, 'now']
    ]
  )
  assert.deepEqual(
    row.standing.map(grant => grant.id),
    [1, 2, 3].map(n => 'stand_' + String(n).repeat(22))
  )
  // A record whose switches cannot be read has no grant that counts, and its row lists none.
  const broken = withGrants()
  broken.switches.web_address.grants[0].digest = 'sha256:' + '0'.repeat(64)
  assert.deepEqual(rowsOf([broken])[0].standing, [])
})
