// Contract E, CONTEXT, what a follow-up knows. No assertion here reads a part other than history and references:
// the others hold text that is written for a model.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {createContext, instructions} from '../../hub/engine-context.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {openJournal} from '../../hub/engine-journal.js'
import {openStore} from '../../hub/engine-store.js'
import {createAccess} from '../../hub/connections.js'
import {registry} from '../../hub/action-registry.js'
import {requester} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {clock} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

// The room that references and history share in these tests, and a model that leaves exactly that room.
const contextBytes = 65536
const sized = text => (contextBytes + Buffer.byteLength(text) + Buffer.byteLength(instructions['reasoning-1'])) / 3
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const account = uuid(1),
  workspace = uuid(2),
  constellation = uuid(3),
  A = uuid(10),
  B = uuid(11)
const owner = {kind: 'owner', id: account, label: 'none'}

const surface = (kind, more = {}) =>
  requester({
    kind,
    id: A,
    account: {id: account, standing: 'owner'},
    constellation,
    workspace,
    machine: A,
    grant: 'none',
    origin: 'none',
    author: owner,
    ...more
  })
const app = surface('coordinator')
const portal = surface('web')
const agent = surface('connection', {
  id: 'agent',
  grant: 1,
  origin: {connection: 'agent', grant: 1},
  author: {kind: 'connection', id: 'agent', label: 'none'}
})

const rowOf = (kind, id, body, more = {}) => ({
  kind,
  id,
  revision: 1,
  title: id,
  account,
  workspace,
  author: owner,
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe: 'none',
  status: 'known',
  body,
  ...more
})
const chatRow = (id, rows = [], more = {}) => rowOf('chat', id, {rows, turns: [], files: []}, more)
const note = (id, more = {}) => rowOf('note', id, {text: `text of ${id}`, diagrams: [], files: []}, more)
const ref = (kind, id) => ({kind, id, revision: null})

const step = (index, state, more = {}) => ({
  index,
  action: 'tasks.run',
  state,
  reason: null,
  receipt: null,
  machine: null,
  provider: null,
  ...more
})

// A chat of the engine over plain maps. say() adds a run that asked and, with an answer, was answered.
function world({items = [], settings = {}} = {}) {
  const chats = new Map(),
    runs = new Map(),
    operations = new Map(),
    texts = new Map(),
    receipts = new Map(),
    steps = new Map(),
    rows = new Map(),
    stored = new Map(items.map(item => [item.kind + ':' + item.id, item])),
    reads = {texts: 0}
  const put = (id, text, author = owner) => texts.set(id, {id, author, text, sha: sha(Buffer.from(text))})
  const view = {
    row: (table, id) => (table === 'chats' ? (rows.get(id) ?? null) : null),
    rows: () => [],
    heads: () => [],
    text: id => (reads.texts++, texts.get(id) ?? null),
    chat: id => (chats.has(id) ? {runs: chats.get(id)} : null),
    run: id => runs.get(id) ?? null,
    operation: id => operations.get(id) ?? null,
    receipts: id => receipts.get(id) ?? [],
    steps: id => steps.get(id) ?? [],
    connection: () => null,
    connections: () => [],
    setting: name => settings[name] ?? null
  }
  const say = (chat, ask, answer, {by = app, input = {}, restrictedTo = 'none', learn = true, at = []} = {}) => {
    const n = runs.size + 1,
      id = 'run_' + n
    if (!chats.has(chat)) chats.set(chat, [])
    chats.get(chat).push(id)
    runs.set(id, {
      id,
      turn: null,
      kind: 'turn',
      operation: 'op_' + n,
      requester: by,
      account,
      restrictedTo,
      learn
    })
    put('ask_' + n, JSON.stringify({text: ask, ...input}))
    operations.set('op_' + n, {action: 'luma.ask', input: 'ask_' + n})
    steps.set(id, at)
    if (answer !== null) {
      put('answer_' + n, answer, {kind: 'provider', id: 'p', label: 'none'})
      receipts.set(id, [{action: 'luma.ask', evidence: {kind: 'reply', ref: 'answer_' + n}}])
    }
    return id
  }
  const products = {item: (_, {kind, id}) => stored.get(kind + ':' + id) ?? null, read: () => ({ok: false})}
  const context = contextOver(products)
  const build = ({by = app, continues = 'c', references = [], text = 'go on', host = A, localOnly = false} = {}) =>
    shown(
      context.build(view, {
        run: 'now',
        requester: by,
        route: {id: 'route', revision: 1, host, context: sized(text)},
        purpose: 'turn',
        text,
        references,
        continues,
        localOnly
      })
    )
  return {say, build, rows, steps, runs, chats, stored, reads}
}

function contextOver(products) {
  const time = clock({at: 1000})
  const access = createAccess({clock: time, registry, authority: {revocations: () => []}, bridge: null, machineId: A})
  return createContext({isolation: createIsolation({access}), access, registry, products, clock: time})
}

// The two parts that are data, taken apart. The part of what is open is the one whose value is no text.
function shown(built) {
  const of = name => built.parts.filter(part => part.name === name)
  const history = of('history').map(part => JSON.parse(part.text))
  const open = history.find(one => typeof one.value !== 'string') ?? null
  const said = history.filter(one => one !== open)
  return {
    ...built,
    open: open?.value ?? null,
    said: said.map(one => one.value),
    authors: said.map(one => one.author.kind),
    referred: of('references').map(part => JSON.parse(part.text)),
    size: [...of('references'), ...of('history')].reduce((sum, part) => sum + Buffer.byteLength(part.text), 0),
    openBytes: open ? Buffer.byteLength(of('history')[0].text) : 0
  }
}

const long = n => 'x'.repeat(n)

test('Gate list 81: a question in a chat of 1,000 turns reads no more texts than one in a chat of 40, counted by the view', () => {
  const asked = turns => {
    const w = world()
    for (let i = 0; i < turns; i++) w.say('c', long(4000), long(4000))
    const built = w.build()
    return {reads: w.reads.texts, built}
  }
  const short = asked(40),
    big = asked(1000)
  assert.equal(big.reads, short.reads)
  assert.deepEqual(big.built.left, [{kind: 'history', reason: 'budget'}])
  assert.ok(big.built.size <= contextBytes)
})

test('links 1,300 and 20,000 characters back, two open steps, a stopped step, a changed provider: IDs, states and references stand in the part of what is open, and a machine or a provider in it is the one of the first turn', () => {
  const w = world({items: [note('links'), note('older')]})
  w.say('c', 'read these links', null, {
    input: {references: [ref('note', 'older')], provider: 'first'},
    at: [step(0, 'stopped', {machine: B, provider: 'first', reason: 'stopped'})]
  })
  w.say('c', 'do both', 'x'.repeat(20_000), {
    input: {references: [ref('note', 'links')]},
    at: [
      step(0, 'done', {machine: B, provider: 'first', receipt: {id: 'rcpt_1'}}),
      step(1, 'waiting', {machine: B, provider: 'first'}),
      step(2, 'blocked', {reason: 'limit_reached'})
    ]
  })
  w.say('c', 'and this', long(1300), {input: {provider: 'second'}})
  const {open} = w.build({text: 'do the second one'})
  assert.deepEqual(open.runs, [
    {
      turn: 'run_1',
      operation: 'op_1',
      machine: B,
      provider: 'first',
      steps: [{index: 0, action: 'tasks.run', state: 'stopped', reason: 'stopped', receipt: null}],
      references: [ref('note', 'older')]
    },
    {
      turn: 'run_2',
      operation: 'op_2',
      machine: B,
      provider: 'first',
      steps: [
        {index: 0, action: 'tasks.run', state: 'done', reason: null, receipt: 'rcpt_1'},
        {index: 1, action: 'tasks.run', state: 'waiting', reason: null, receipt: null},
        {index: 2, action: 'tasks.run', state: 'blocked', reason: 'limit_reached', receipt: null}
      ],
      references: [ref('note', 'links')]
    }
  ])
  assert.deepEqual(open.references, [ref('note', 'older'), ref('note', 'links')])
  assert.ok(!JSON.stringify(open).includes('read these links'))
})

test('a reference that may not be read any more is not named in the open work and stands in left', () => {
  const w = world({items: [note('gone', {account: uuid(99)})]})
  w.say('c', 'read it', null, {input: {references: [ref('note', 'gone'), ref('note', 'away')]}})
  const built = w.build()
  assert.equal(built.open, null)
  assert.deepEqual(
    built.left.filter(one => one.kind === 'note'),
    [
      {kind: 'note', reason: 'not_found'},
      {kind: 'note', reason: 'not_found'}
    ]
  )
})

test('the part of what is open is at most 4,096 bytes, stands before the turns and is not cut by their text', () => {
  const w = world()
  for (let i = 0; i < 30; i++)
    w.say('c', long(contextBytes), null, {at: [step(0, 'failed'), step(1, 'failed'), step(2, 'failed')]})
  w.say('c', 'last', 'answer')
  const built = w.build()
  assert.ok(built.openBytes > 0 && built.openBytes <= 4096)
  assert.equal(built.open.runs.at(-1).operation, 'op_30')
  assert.deepEqual(built.said, ['last', 'answer'])
  assert.ok(built.size <= contextBytes)
})

test('an open run that is restricted or local_only is not in the open work', () => {
  const w = world()
  w.say('c', 'a', null, {input: {local_only: true}, at: [step(0, 'failed')]})
  w.say('c', 'b', null, {restrictedTo: [B], at: [step(0, 'failed')]})
  const built = w.build()
  assert.equal(built.open, null)
  assert.deepEqual(built.left, [
    {kind: 'history', reason: 'local_only'},
    {kind: 'history', reason: 'restricted'}
  ])
})

test('a greeting brings neither history nor open work. A restricted or local_only run stays out as before', () => {
  const w = world()
  w.say('c', 'open one', 'an answer', {at: [step(0, 'blocked')]})
  const greeting = w.build({text: 'Hello!'})
  assert.deepEqual([greeting.said, greeting.open, greeting.left], [[], null, []])
  const out = world()
  out.say('c', 'secret', 'kept', {input: {local_only: true}})
  out.say('c', 'far', 'away', {restrictedTo: [B]})
  const built = out.build()
  assert.deepEqual(built.said, [])
  assert.deepEqual(built.left, [
    {kind: 'history', reason: 'local_only'},
    {kind: 'history', reason: 'restricted'}
  ])
  assert.deepEqual(out.build({localOnly: true, host: B}).said, ['secret', 'kept', 'far', 'away'])
})

test('the turns of the row of an imported chat come behind those of the runs, by the same budget', () => {
  const imported = text => ({author: owner, text, at: 1})
  const w = world()
  w.rows.set('c', chatRow('c', [imported('old one'), imported('old two')]))
  w.say('c', 'new', 'reply')
  assert.deepEqual(w.build().said, ['old one', 'old two', 'new', 'reply'])
  const full = world()
  full.rows.set('c', chatRow('c', [imported('old one')]))
  full.say('c', long(contextBytes - 1000), 'reply')
  full.say('c', long(2000), 'last')
  const built = full.build()
  assert.deepEqual(built.said, ['reply', long(2000), 'last'])
  assert.deepEqual(built.left, [{kind: 'history', reason: 'budget'}])
})

test('an imported chat with no run yet gives its turns', () => {
  const w = world()
  w.rows.set('c', chatRow('c', [{author: owner, text: 'imported', at: 1}]))
  assert.deepEqual(w.build().said, ['imported'])
})

test('a products double with withheld true, for a chat with a row and for one with runs alone: the portal gets no history, no reference and left not_found, the app gets both', () => {
  for (const withRow of [true, false]) {
    const w = world({items: [chatRow('c', [], {withheld: true})]})
    if (withRow) w.rows.set('c', chatRow('c'))
    w.say('c', 'mine', 'yes', {at: [step(0, 'failed')]})
    const web = w.build({by: portal, references: [ref('chat', 'c')]})
    assert.deepEqual([web.said, web.open, web.referred], [[], null, []])
    assert.deepEqual(web.left, [
      {kind: 'chat', reason: 'not_found'},
      {kind: 'history', reason: 'not_found'}
    ])
    const here = w.build({references: [ref('chat', 'c')]})
    assert.deepEqual(here.said, ['mine', 'yes'])
    assert.deepEqual(
      here.referred.map(one => one.value),
      ['mine', 'yes']
    )
  }
})

test('a chat of a connection with two turns and no row, referenced from a new chat: both asks and answers are quoted with their author, and learn is false', () => {
  const w = world({items: [chatRow('theirs', [], {ownerOfChat: {kind: 'connection', id: 'agent', account}})]})
  w.say('theirs', 'ask one', 'answer one', {by: agent})
  w.say('theirs', 'ask two', 'answer two', {by: agent})
  const built = w.build({continues: null, references: [ref('chat', 'theirs')]})
  assert.deepEqual(
    built.referred.map(one => [one.value, one.author.kind, one.author.id]),
    ['ask one', 'answer one', 'ask two', 'answer two'].map(value => [value, 'connection', 'agent'])
  )
  assert.equal(built.learn, false)
  assert.deepEqual(
    built.manifest.map(entry => [entry.kind, entry.id]),
    [['chat', 'theirs']]
  )
})

test('a referenced chat is quoted newest back inside the budget, and what keeps a run out of history keeps it out', () => {
  const w = world({items: [chatRow('other')]})
  w.say('other', long(contextBytes), 'first')
  w.say('other', 'hidden', 'too', {input: {local_only: true}})
  w.say('other', 'second', 'third')
  const built = w.build({continues: null, references: [ref('chat', 'other')]})
  assert.deepEqual(
    built.referred.map(one => one.value),
    ['first', 'second', 'third']
  )
  assert.deepEqual(built.left, [
    {kind: 'chat', reason: 'local_only'},
    {kind: 'chat', reason: 'budget'}
  ])
})

test('providers.on false: tools is [], and true or not set: the two entries as before', () => {
  const off = world({settings: {'providers.on': false}}).build({continues: null})
  assert.deepEqual(off.tools, [])
  assert.equal(off.bytes['tool-schemas'], 0)
  for (const settings of [{'providers.on': true}, {}]) {
    const built = world({settings}).build({continues: null})
    assert.deepEqual(
      built.tools.map(tool => tool.name),
      ['look_up', 'hand_over']
    )
  }
})

test('a restart between two turns: the same open work', async t => {
  const file = join(tempFolder(t), 'store')
  const time = clock({at: 1000})
  let store, journal
  const open = () => {
    store = openStore({file, key: Buffer.alloc(32, 7), id: 'store_1', machine: 'machine_1', program: 'program_1'})
    journal = openJournal({store, clock: time, moves: {running: ['failed']}, versions: [1]})
  }
  open()
  t.after(() => journal.close())
  const head = {
    epoch: 1,
    workspace,
    account,
    requester: {kind: 'coordinator', id: A, account, machine: A, grant: 'none', origin: 'none'},
    run: 'run_1',
    step: null,
    operation: 'op_1'
  }
  const input = JSON.stringify({text: 'do it'})
  await journal.transact(() => ({
    changes: [
      {
        table: 'texts',
        id: 'ask_1',
        value: {id: 'ask_1', author: owner, text: input, bytes: Buffer.byteLength(input), sha: sha(Buffer.from(input))}
      }
    ],
    entries: [
      {
        ...head,
        type: 'run.opened',
        chat: 'c',
        kind: 'turn',
        contract: 'contract_1',
        registry: 'registry_1',
        turn: null,
        parent: null,
        deadline: null,
        asked: [],
        automation: null,
        draftedBy: null
      },
      {
        ...head,
        type: 'operation.reserved',
        action: 'luma.ask',
        version: 1,
        digest: 'digest_1',
        origin: 'ask',
        minted: 'key_1',
        chat: 'c',
        keySha: null,
        deadline: null,
        base: null,
        commit: null,
        target: {kind: 'none', id: 'none', revision: null},
        input: 'ask_1',
        separateFrom: null,
        admission: {
          via: 'app',
          connection: 'none',
          grant: 'none',
          epoch: 1,
          registry: 'registry_1',
          standing: 'owner',
          constellation,
          review: false,
          at: 1000,
          switches: null
        }
      },
      {
        ...head,
        type: 'step.opened',
        step: 0,
        index: 0,
        action: 'tasks.run',
        title: 'Run',
        required: true,
        machine: B,
        provider: 'first',
        inputRevision: null
      },
      {...head, type: 'state', step: 0, of: 0, from: 'running', to: 'failed', reason: 'busy'}
    ]
  }))
  const products = {item: () => null, read: () => ({ok: false})}
  const build = () =>
    shown(
      contextOver(products).build(journal.view, {
        run: 'now',
        requester: app,
        route: {id: 'route', revision: 1, host: A},
        purpose: 'turn',
        text: 'go on',
        references: [],
        continues: 'c',
        localOnly: false
      })
    )
  const before = build()
  await journal.close()
  open()
  const after = build()
  assert.equal(before.open.runs[0].steps[0].reason, 'busy')
  assert.deepEqual(after.open, before.open)
  assert.deepEqual(after.said, before.said)
})
