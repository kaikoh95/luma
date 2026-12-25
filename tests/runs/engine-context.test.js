// Contract E: the shipped context part over the shipped access and isolation and a view made of plain data.
// The fixed instructions are compared by length or as a yes or no alone, so that no failed check prints them.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cacheKey, createContext, discovery, instructions} from '../../hub/engine-context.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {createAccess} from '../../hub/connections.js'
import {registry} from '../../hub/action-registry.js'
import {childOf, requester} from '../../hub/engine-contract.js'
import {canonical, sha} from '../../hub/engine-identity.js'
import {clock} from '../support/clock.js'

// The room that references and history share in these tests, and a model that leaves exactly that room.
const contextBytes = 65536
const sized = text => (contextBytes + Buffer.byteLength(text) + Buffer.byteLength(instructions['reasoning-1'])) / 3
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const account = uuid(1),
  workspace = uuid(2),
  constellation = uuid(3),
  A = uuid(10),
  B = uuid(11),
  C = uuid(12)
const owner = {kind: 'owner', id: account, label: 'none'}
const agentAuthor = {kind: 'connection', id: 'agent', label: 'none'}
const outside = {kind: 'external', id: 'none', label: 'none'}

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
const note = (id, more = {}, text = `words of ${id}`) =>
  rowOf('note', id, {text, diagrams: [], published: null, files: []}, more)
const universe = (id, guidance, more = {}) => rowOf('universe', id, {guidance}, more)

const person = requester({
  kind: 'coordinator',
  id: A,
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: A,
  grant: 'none',
  origin: 'none',
  author: owner
})
const agent = requester({
  kind: 'connection',
  id: 'agent',
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: A,
  grant: 1,
  origin: {connection: 'agent', grant: 1},
  author: agentAuthor
})

const record = (scopes, targets) => ({
  id: 'agent',
  account,
  door: 'local',
  device: A,
  label: 'agent',
  base: 'active',
  holds: [],
  switches: {
    version: 1,
    reasoning_start: 'press',
    task_and_workflow_start: 'press',
    device_action: 'press',
    own_note_save: 'press',
    web_address: 'press'
  },
  scopes: scopes.map(([scope, action]) => ({
    scope,
    actions: [action],
    targets,
    providers: 'none',
    universes: 'none',
    automations: 'none'
  })),
  grantRevision: 1
})

const table = {note: 'notes', universe: 'universes', 'universe-entry': 'universes', media: 'media', chat: 'chats'}

// rows are item rows. runs are the earlier runs of the chat 'c', oldest first. scopes and targets are the grant of
// the connection 'agent'. hits are what a search of each action finds. coordinator is the machineId that the part is
// made with, left out where it is undefined. opened holds each item that was asked of the products.
function world({
  rows = [],
  runs = [],
  scopes = [],
  targets = 'all',
  hits = {},
  tools = registry,
  coordinator,
  owns
} = {}) {
  const tables = {notes: new Map(), universes: new Map(), media: new Map(), chats: new Map()}
  for (const row of rows) tables[table[row.kind]].set(row.id, row)
  const texts = new Map(),
    stored = (id, author, text) => texts.set(id, {id, author, text, sha: sha(Buffer.from(text))})
  const earlier = new Map()
  runs.forEach((one, i) => {
    const {asked = `asked ${i}`, answered = `answer ${i}`, input = {}, more = {}} = one
    stored('asked_' + i, owner, JSON.stringify({text: asked, ...input}))
    stored('answer_' + i, {kind: 'model', id: 'alpha', label: 'none'}, answered)
    earlier.set('r' + i, {
      id: 'r' + i,
      requester: person,
      account,
      operation: 'o' + i,
      restrictedTo: 'none',
      learn: true,
      ...more
    })
  })
  const records = scopes.length ? [record(scopes, targets)] : []
  const view = {
    row: (name, id) => tables[name]?.get(id) ?? null,
    rows: name => [...(tables[name]?.values() ?? [])],
    heads: name => [...(tables[name]?.values() ?? [])],
    text: id => texts.get(id) ?? null,
    connection: id => records.find(one => one.id === id) ?? null,
    connections: () => records,
    setting: () => null,
    chat: id => (id === 'c' ? {runs: [...earlier.keys()]} : null),
    run: id => earlier.get(id) ?? (id === 'now' ? {id, parent: null, chat: null, operation: 'now'} : undefined),
    // The earlier turns ended well, so their chat has nothing open.
    steps: () => [],
    operation: id => ({action: 'luma.ask', input: 'asked_' + id.slice(1)}),
    receipts: id => [{action: 'luma.ask', evidence: {kind: 'reply', ref: 'answer_' + id.slice(1)}}]
  }
  const searched = [],
    opened = []
  const products = {
    item: (_, {kind, id}) => (opened.push(kind + ':' + id), tables[table[kind]].get(id) ?? null),
    read(_, {action, input, allowed}) {
      searched.push([action, input.text])
      return {
        ok: true,
        data: (hits[action] ?? [])
          .filter(row => allowed(row))
          .map(row => ({kind: row.kind, source: {kind: row.kind, id: row.id}}))
      }
    }
  }
  const time = clock({at: 1000})
  const access = createAccess({
    clock: time,
    registry,
    authority: {revocations: () => []},
    bridge: null,
    machineId: A
  })
  const context = createContext({
    isolation: createIsolation({access}),
    access,
    registry: tools,
    products,
    clock: time,
    ...(coordinator && {machineId: coordinator}),
    ...(owns && {owns})
  })
  const build = ({by = person, host = A, text = 'sum it up', references = [], continues = null, ...more} = {}) =>
    context.build(view, {
      run: 'now',
      requester: by,
      route: {id: 'route', revision: 1, host, context: sized(text)},
      purpose: 'turn',
      text,
      references,
      continues,
      localOnly: false,
      ...more
    })
  const lookUp = ({by = person, host = A, kind, query, id, ...more}) =>
    context.lookUp(view, {run: 'now', requester: by, route: {id: 'route', revision: 1, host}, kind, query, id, ...more})
  return {build, lookUp, context, view, tables, searched, opened}
}

const ref = (kind, id, revision = null) => ({kind, id, revision})
const of = (built, name) => built.parts.filter(part => part.name === name)
const quoted = (built, name) => of(built, name).map(part => JSON.parse(part.text))
const referenced = built => quoted(built, 'references').map(one => one.source.id)
const said = built => quoted(built, 'history').map(one => one.value)
const shapeOf = built => built.parts.map(part => [part.name, part.trusted])
const fixed = () => instructions['reasoning-1']

test('A plain greeting gets the fixed instructions, its own words and two look-up entries only', () => {
  // There is history to continue, and none of it comes in.
  const built = world({runs: [{}]}).build({text: 'Good morning!', continues: 'c'})
  assert.deepEqual(shapeOf(built), [
    ['wrapper', true],
    ['guidance', true],
    ['other', false]
  ])
  assert.ok(built.parts[0].text === fixed(), 'the wrapper is not the fixed instructions')
  assert.equal(built.parts.at(-1).text, 'Good morning!')
  assert.deepEqual(
    built.tools.map(tool => tool.name),
    ['look_up', 'hand_over']
  )
  assert.deepEqual(built.manifest, [])
  assert.deepEqual(built.left, [])
})

test('A greeting that names a reference is no plain greeting', () => {
  const built = world({rows: [note('n1')], runs: [{}]}).build({
    text: 'hello',
    references: [ref('note', 'n1')],
    continues: 'c'
  })
  assert.deepEqual(referenced(built), ['n1'])
  assert.deepEqual(said(built), ['asked 0', 'answer 0'])
  assert.equal(built.learn, true)
})

test('A plain greeting stays under 1,500 estimated input tokens', () => {
  const built = world().build({text: 'good afternoon'})
  const bytes = Object.values(built.bytes).reduce((a, b) => a + b, 0)
  // The estimate of the trace: four bytes to a token.
  assert.ok(Math.ceil(bytes / 4) < 1500, `${Math.ceil(bytes / 4)} tokens`)
})

test('The fixed instructions are at most 2,000 bytes', () => {
  for (const [id, text] of Object.entries(instructions))
    assert.ok(Buffer.byteLength(text) <= 2000, `${id} has ${Buffer.byteLength(text)} bytes`)
})

test('Each part of a request is counted in bytes under its own name', () => {
  const built = world({
    rows: [note('n1', {}, 'é'.repeat(30)), note('n2'), universe('u1', {text: 'Keep it short', revision: 1})],
    runs: [{}]
  }).build({references: [ref('note', 'n1'), ref('note', 'n2')], continues: 'c'})
  const expected = {'tool-schemas': Buffer.byteLength(canonical(discovery))}
  for (const part of built.parts) expected[part.name] = (expected[part.name] ?? 0) + Buffer.byteLength(part.text)
  assert.deepEqual(built.bytes, expected)
  assert.deepEqual(Object.keys(built.bytes).sort(), [
    'guidance',
    'history',
    'other',
    'owner-instructions',
    'references',
    'tool-schemas',
    'wrapper'
  ])
})

test('A referenced note is quoted as data with its author and is never trusted', () => {
  const row = note('n1')
  const built = world({rows: [row]}).build({references: [ref('note', 'n1')]})
  const [part] = of(built, 'references')
  assert.equal(part.trusted, false)
  assert.deepEqual(JSON.parse(part.text), {
    kind: 'note',
    author: owner,
    source: {kind: 'note', id: 'n1', revision: 1, sha: sha(row.body)},
    value: {text: 'words of n1', diagrams: []}
  })
  for (const trusted of built.parts.filter(one => one.trusted))
    assert.ok(!trusted.text.includes('words of n1'), 'the words of the note stand in a trusted part')
})

test('A note that a connection drafted names that connection as author after the owner saved it', () => {
  const built = world({rows: [note('n1', {draftedBy: agentAuthor})]}).build({references: [ref('note', 'n1')]})
  assert.deepEqual(quoted(built, 'references')[0].author, agentAuthor)
  assert.deepEqual(built.manifest[0].author, agentAuthor)
})

test('A copy of a text that a client sends beside its reference is left out', () => {
  const built = world({rows: [note('n1')]}).build({
    references: [{...ref('note', 'n1'), text: 'client-copy', excerpt: 'client-copy'}]
  })
  assert.deepEqual(referenced(built), ['n1'])
  assert.ok(!built.parts.some(part => part.text.includes('client-copy')), 'the copy of the client came in')
})

test('A reference that this requester may not read is left out as not_found', () => {
  const rows = [note('theirs', {account: uuid(9)}), note('elsewhere', {restrictedTo: [B]})]
  const built = world({rows}).build({
    references: [ref('note', 'theirs'), ref('note', 'elsewhere'), ref('note', 'missing')]
  })
  assert.deepEqual(referenced(built), [])
  assert.deepEqual(built.left, Array(3).fill({kind: 'note', reason: 'not_found'}))
})

test('A reference with an older revision is left out as stale_revision', () => {
  const built = world({rows: [note('n1', {revision: 3}), note('n2', {revision: 3})]}).build({
    references: [ref('note', 'n1', 2), ref('note', 'n2', 3)]
  })
  assert.deepEqual(referenced(built), ['n2'])
  assert.deepEqual(built.left, [{kind: 'note', reason: 'stale_revision'}])
})

test('A reference that does not fit the size limit is left out as budget', () => {
  const built = world({rows: [note('large', {}, 'a'.repeat(contextBytes)), note('n2')]}).build({
    references: [ref('note', 'large'), ref('note', 'n2')]
  })
  assert.deepEqual(referenced(built), ['n2'])
  assert.deepEqual(built.left, [{kind: 'note', reason: 'budget'}])
})

test('References take room before history does', () => {
  const rows = [note('n1', {}, 'a'.repeat(contextBytes - 2000))]
  const make = () => world({rows, runs: [{answered: 'b'.repeat(2000)}]})
  assert.equal(said(make().build({continues: 'c'})).length, 2)
  const built = make().build({references: [ref('note', 'n1')], continues: 'c'})
  assert.deepEqual(referenced(built), ['n1'])
  assert.deepEqual(said(built), [])
  // What no longer fits, and all that is older, stands as one row.
  assert.deepEqual(built.left, [{kind: 'history', reason: 'budget'}])
})

test('A Universe itself cannot be quoted as a reference', () => {
  const built = world({rows: [universe('u1', {text: 'Keep it short', revision: 1})]}).build({
    references: [ref('universe', 'u1')]
  })
  assert.deepEqual(referenced(built), [])
  assert.deepEqual(built.left, [{kind: 'universe', reason: 'not_found'}])
})

test('Earlier turns come in only when their chat is continued', () => {
  const made = world({runs: [{}]})
  assert.deepEqual(said(made.build()), [])
  assert.deepEqual(said(made.build({continues: 'c'})), ['asked 0', 'answer 0'])
})

test('Where history does not fit the newest turns are kept', () => {
  const answered = letter => letter + 'x'.repeat(30_000)
  const built = world({runs: ['a', 'b', 'c'].map(letter => ({answered: answered(letter)}))}).build({
    continues: 'c'
  })
  assert.deepEqual(
    said(built).map(text => text.slice(0, 7)),
    ['asked 1', answered('b').slice(0, 7), 'asked 2', answered('c').slice(0, 7)]
  )
  // What no longer fits, and all that is older, stands as one row.
  assert.deepEqual(built.left, [{kind: 'history', reason: 'budget'}])
})

test('A local-only answer comes into the history of local-only questions alone', () => {
  const made = world({runs: [{input: {local_only: true}}]})
  const usual = made.build({continues: 'c'})
  assert.deepEqual(said(usual), [])
  assert.deepEqual(usual.left, [{kind: 'history', reason: 'local_only'}])
  assert.deepEqual(said(made.build({continues: 'c', localOnly: true})), ['asked 0', 'answer 0'])
})

test('An earlier run that this route may not read stays out of history', () => {
  const made = world({runs: [{more: {restrictedTo: [B]}}]})
  const built = made.build({continues: 'c'})
  assert.deepEqual(said(built), [])
  assert.deepEqual(built.left, [{kind: 'history', reason: 'restricted'}])
  assert.equal(said(made.build({continues: 'c', host: B})).length, 2)
})

test('Two restricted items together may be read only by the machines that both allow', () => {
  const rows = [note('n1', {restrictedTo: [A, B]}), note('n2', {restrictedTo: [C, A]})]
  const built = world({rows}).build({references: [ref('note', 'n1'), ref('note', 'n2')]})
  assert.deepEqual(referenced(built), ['n1', 'n2'])
  assert.deepEqual(built.restrictedTo, [A])
})

test('Standing guidance stands once in a part of its own', () => {
  const rows = [
    universe('u1', {text: 'Keep it short', revision: 1}),
    universe('u2', {text: 'Keep it short', revision: 4})
  ]
  const built = world({rows}).build()
  assert.deepEqual(
    of(built, 'owner-instructions').map(part => [part.text, part.trusted]),
    [['Keep it short', true]]
  )
  assert.equal(built.parts.filter(part => part.text.includes('Keep it short')).length, 1)
})

test('Guidance with scope words comes in only when the request names one', () => {
  const made = world({
    rows: [universe('u1', [{text: 'Use pounds', revision: 1, restrictedTo: 'none', scope: ['invoice']}])]
  })
  const without = made.build({text: 'sum up the invoices'})
  assert.deepEqual(of(without, 'owner-instructions'), [])
  assert.deepEqual(without.left, [])
  const named = made.build({text: 'Write an Invoice now'})
  assert.equal(of(named, 'owner-instructions')[0].text, 'Use pounds')
})

test('Guidance that this route may not read is left out and named', () => {
  const made = world({rows: [universe('u1', {text: 'Use pounds', revision: 1}, {restrictedTo: [B]})]})
  const built = made.build()
  assert.deepEqual(of(built, 'owner-instructions'), [])
  assert.deepEqual(built.left, [{kind: 'guidance', reason: 'restricted'}])
  assert.equal(of(made.build({host: B}), 'owner-instructions').length, 1)
})

test('A connection gets no standing guidance', () => {
  const made = world({
    rows: [universe('u1', {text: 'Use pounds', revision: 1})],
    scopes: [['universe:read', 'universe.search']]
  })
  assert.equal(of(made.build(), 'owner-instructions').length, 1)
  assert.deepEqual(of(made.build({by: agent}), 'owner-instructions'), [])
  assert.deepEqual(of(made.build({by: childOf(agent)}), 'owner-instructions'), [])
})

test('A question with text by a connection or an outside source teaches nothing', () => {
  const rows = [note('mine'), note('theirs', {author: agentAuthor}), note('web', {author: outside})]
  const made = world({rows})
  const learns = id => made.build({references: [ref('note', id)]}).learn
  assert.deepEqual([learns('mine'), learns('theirs'), learns('web')], [true, false, false])
  assert.equal(made.build().learn, true)
  assert.equal(made.build({by: agent}).learn, false)
})

test('History that must not teach marks the new question too, but a greeting does not', () => {
  const unlearnt = asked => world({runs: [{asked, more: {learn: false}}]}).build({continues: 'c'})
  assert.equal(unlearnt('read that page').learn, false)
  assert.equal(unlearnt('hello').learn, true)
})

test('An item is judged again each time it is used', () => {
  const made = world({rows: [note('n1')]})
  const references = [ref('note', 'n1')]
  assert.deepEqual(referenced(made.build({references})), ['n1'])
  // The same row and revision, so the quote that was kept would still match.
  made.tables.notes.get('n1').status = 'unknown'
  const again = made.build({references})
  assert.deepEqual(referenced(again), [])
  assert.deepEqual(again.left, [{kind: 'note', reason: 'not_found'}])
})

test('A cached quote is bound to requester, workspace, grant, route and item revision', () => {
  const route = {id: 'route', revision: 1, host: A}
  const item = {kind: 'note', id: 'n1', revision: 1}
  const key = cacheKey(agent, route, item)
  assert.equal(cacheKey({...agent}, {...route}, {...item}), key)
  const others = [
    cacheKey(person, route, item),
    cacheKey({...agent, workspace: uuid(8)}, route, item),
    cacheKey({...agent, origin: {connection: 'agent', grant: 2}}, route, item),
    cacheKey(agent, {...route, id: 'other'}, item),
    cacheKey(agent, {...route, revision: 2}, item),
    cacheKey(agent, route, {...item, revision: 2})
  ]
  assert.equal(new Set([key, ...others]).size, others.length + 1)
})

test('A tool is found by words of its ID, title or line, five at most', () => {
  const tool = (id, title = 'none', line = 'none') => ({id, title, line})
  const held = [
    tool('garden.water'),
    tool('a.one', 'Prune the roses'),
    tool('a.two', 'none', 'Lists every orchard'),
    tool('a.three')
  ]
  const many = Array.from({length: 7}, (_, i) => tool('lamp.' + i))
  const made = world({tools: {summaryFor: () => [...held, ...many]}})
  const found = query => made.lookUp({kind: 'tool', query}).summaries.map(one => one.id)
  assert.deepEqual(found('garden'), ['garden.water'])
  assert.deepEqual(found('roses'), ['a.one'])
  assert.deepEqual(found('orchard'), ['a.two'])
  assert.deepEqual(found('lamp'), ['lamp.0', 'lamp.1', 'lamp.2', 'lamp.3', 'lamp.4'])
  assert.deepEqual(found('nothing here'), [])
})

// An answer with a schema holds text that is written for a model, so only yes or no and the code are compared.
test("A tool schema outside the requester's rights is not found", () => {
  const made = world({scopes: [['notes:read', 'notes.read']]})
  const answer = (by, id) => {
    const {ok, code = null} = made.lookUp({by, kind: 'tool', id})
    return {ok, code}
  }
  assert.deepEqual(answer(person, 'notes.draft.new'), {ok: true, code: null})
  assert.deepEqual(answer(agent, 'notes.read'), {ok: true, code: null})
  assert.deepEqual(answer(agent, 'notes.draft.new'), {ok: false, code: 'not_found'})
})

const entry = (id, more) => rowOf('universe-entry', id, {text: id}, more)

test('A look-up in stored items puts Universe entries before notes', () => {
  const hits = {
    'universe.search': ['e1', 'e2', 'e3'].map(id => entry(id)),
    'notes.search': ['n1', 'n2', 'n3'].map(id => note(id))
  }
  const answer = world({hits}).lookUp({kind: 'context', query: 'garden'})
  assert.deepEqual(
    answer.summaries.map(hit => hit.source.id),
    ['e1', 'e2', 'e3', 'n1', 'n2']
  )
})

test("A connection's look-up finds only what its read rights cover, and so does that of its child run", () => {
  const hits = {'universe.search': [entry('e1')], 'notes.search': [note('n1'), note('n2')]}
  const made = world({hits, scopes: [['notes:read', 'notes.read']], targets: ['n2']})
  for (const by of [agent, childOf(agent)]) {
    made.searched.length = 0
    const answer = made.lookUp({by, kind: 'context', query: 'garden'})
    assert.deepEqual(
      answer.summaries.map(hit => hit.source.id),
      ['n2']
    )
    assert.deepEqual(made.searched, [['notes.search', 'garden']])
  }
})

// Contract 5.21, IN A TURN: the readers of a turn are the host of the model and the target machine.
const entriesFor = (...sets) =>
  sets.map(([id, ...machines]) => entry(id, {universe: 'u1', restrictedTo: machines, body: {text: 'words of ' + id}}))
const three = () => [universe('u1', null), ...entriesFor(['eA', A], ['eB', B], ['eAB', A, B])]
const mentions = (...list) => list.map(id => ref('universe-entry', id))
const leftOut = n => Array.from({length: n}, () => ({kind: 'universe-entry', reason: 'not_found'}))

test('target A and a model on B: an entry for A alone and one for B alone stay out, one for A and B comes in', () => {
  const built = world({rows: three()}).build({host: B, target: A, references: mentions('eA', 'eB', 'eAB')})
  assert.deepEqual(referenced(built), ['eAB'])
  assert.deepEqual(built.left, leftOut(2))
  assert.deepEqual(built.restrictedTo, [A, B])
  assert.ok(!JSON.stringify(built).includes('words of eA"') && !JSON.stringify(built).includes('words of eB'))
})

test('guidance with scope words comes in only where one stands whole in the request. One without them comes in as before', () => {
  const made = world({
    rows: [
      universe('u1', [
        {text: 'Use pounds', revision: 1, restrictedTo: 'none', scope: ['invoice', 'tax return']},
        {text: 'Keep it short', revision: 2, restrictedTo: 'none'}
      ])
    ]
  })
  const given = text => of(made.build({text}), 'owner-instructions').map(part => part.text)
  assert.deepEqual(given('sum up the invoices'), ['Keep it short'])
  assert.deepEqual(given('a tax on my return'), ['Keep it short'])
  assert.deepEqual(given('Write an Invoice now'), ['Use pounds\n\nKeep it short'])
  assert.deepEqual(given('file the Tax Return.'), ['Use pounds\n\nKeep it short'])
  assert.deepEqual(made.build({text: 'sum up the invoices'}).left, [])
})

test('a guidance item of a locked Universe and a restricted one are named in left with no text', () => {
  const made = world({
    rows: [
      universe('u1', [{text: 'Sealed words', revision: 1, restrictedTo: 'none'}], {status: 'locked'}),
      universe('u2', [
        {text: 'Only on the other', revision: 1, restrictedTo: [B]},
        {text: 'For nobody', revision: 1, restrictedTo: []}
      ])
    ]
  })
  const built = made.build()
  assert.deepEqual(of(built, 'owner-instructions'), [])
  assert.deepEqual(built.left, [
    {kind: 'guidance', reason: 'locked'},
    {kind: 'guidance', reason: 'restricted'},
    {kind: 'guidance', reason: 'restricted'}
  ])
  assert.deepEqual(built.manifest, [])
  assert.equal(built.restrictedTo, 'none')
  for (const words of ['Sealed words', 'Only on the other', 'For nobody'])
    assert.ok(!JSON.stringify(built).includes(words))
})

test('a greeting: guidance as before and no entry, counted as Contract E says', () => {
  const made = world({
    rows: [universe('u1', {text: 'Keep it short', revision: 1}), ...entriesFor(['e1'])].map(row =>
      row.kind === 'universe-entry' ? {...row, restrictedTo: 'none'} : row
    ),
    hits: {'universe.search': entriesFor(['e1'])},
    runs: [{}]
  })
  const built = made.build({text: 'Hello!', continues: 'c'})
  assert.deepEqual(shapeOf(built), [
    ['wrapper', true],
    ['guidance', true],
    ['owner-instructions', true],
    ['other', false]
  ])
  assert.deepEqual(
    built.manifest.map(one => one.kind),
    ['universe']
  )
  assert.deepEqual(built.left, [])
  assert.equal(built.learn, false)
  // Counted apart: the 1,500 of the greeting are judged without the guidance.
  const {'owner-instructions': standing, ...rest} = built.bytes
  assert.equal(standing, Buffer.byteLength('Keep it short'))
  assert.deepEqual(Object.keys(rest).sort(), ['guidance', 'other', 'tool-schemas', 'wrapper'])
  assert.ok(rest.guidance <= 2000)
  const bytes = Object.values(rest).reduce((a, b) => a + b, 0)
  assert.ok(Math.ceil(bytes / 4) < 1500, `${Math.ceil(bytes / 4)} tokens`)
  // No entry, and nothing was looked for.
  assert.deepEqual([made.opened, made.searched], [[], []])
})

test('a mention of a restricted entry does not bring it in', () => {
  const made = world({rows: three(), coordinator: A})
  const built = made.build({references: mentions('eB')})
  assert.deepEqual(referenced(built), [])
  assert.deepEqual(built.left, leftOut(1))
  assert.ok(!JSON.stringify(built).includes('words of eB'))
})

test('each case of the tests of step 2 and of 5e stays', () => {
  // A part made without machineId, asked without a target: the host of the route is the one reader, as before.
  const made = world({
    rows: [...three(), universe('u2', {text: 'Use pounds', revision: 1}, {restrictedTo: [B]})],
    runs: [{more: {restrictedTo: [B]}}],
    hits: {'universe.search': three().slice(1)}
  })
  const seen = host => {
    const built = made.build({host, references: mentions('eA', 'eB', 'eAB'), continues: 'c'})
    const found = made.lookUp({host, kind: 'context', query: 'words'}).summaries.map(hit => hit.source.id)
    return [referenced(built), of(built, 'owner-instructions').length, said(built).length, found]
  }
  assert.deepEqual(seen(A), [['eA', 'eAB'], 0, 0, ['eA', 'eAB']])
  assert.deepEqual(seen(B), [['eB', 'eAB'], 1, 2, ['eB', 'eAB']])
})

test('the same by look_up in a later call of that turn, and for an earlier run in history that was restricted', () => {
  const runs = [{more: {restrictedTo: [A]}}, {more: {restrictedTo: [B]}}, {more: {restrictedTo: [A, B]}}]
  const made = world({rows: three(), runs, hits: {'universe.search': three().slice(1)}})
  const found = made.lookUp({host: B, target: A, kind: 'context', query: 'words'})
  assert.deepEqual(
    found.summaries.map(hit => hit.source.id),
    ['eAB']
  )
  const built = made.build({host: B, target: A, continues: 'c'})
  assert.deepEqual(said(built), ['asked 2', 'answer 2'])
  assert.deepEqual(built.left, [
    {kind: 'history', reason: 'restricted'},
    {kind: 'history', reason: 'restricted'}
  ])
  assert.deepEqual(built.restrictedTo, [A, B])
})

test("no target and a model on B: the coordinator's own machine is the target. An entry for B alone stays out, one for both comes in. With the model on the coordinator nothing changes", () => {
  const made = world({rows: three(), coordinator: A, hits: {'universe.search': three().slice(1)}})
  const seen = host => {
    const built = made.build({host, references: mentions('eA', 'eB', 'eAB')})
    const found = made.lookUp({host, kind: 'context', query: 'words'}).summaries.map(hit => hit.source.id)
    return [referenced(built), found]
  }
  assert.deepEqual(seen(B), [['eAB'], ['eAB']])
  // The model on the coordinator: what a part without machineId gives for that host.
  const before = world({rows: three(), hits: {'universe.search': three().slice(1)}})
  const there = before.build({host: A, references: mentions('eA', 'eB', 'eAB')})
  assert.deepEqual(seen(A), [referenced(there), ['eA', 'eAB']])
  assert.deepEqual(referenced(there), ['eA', 'eAB'])
  // A target that the input names takes the place of the coordinator's machine.
  assert.deepEqual(referenced(made.build({host: B, target: B, references: mentions('eA', 'eB', 'eAB')})), ['eB', 'eAB'])
})

test('guidance once across Universes, counted apart, and nothing of System in it', () => {
  const made = world({
    rows: [
      universe('u1', [{text: 'Keep it short', revision: 1, restrictedTo: 'none'}]),
      universe('u2', {text: 'Keep it short', revision: 4}),
      universe('u3', [{text: 'Use pounds', revision: 2, restrictedTo: [A, B]}])
    ]
  })
  const built = made.build({text: 'What does System say?'})
  assert.deepEqual(
    of(built, 'owner-instructions').map(part => part.text),
    ['Keep it short\n\nUse pounds']
  )
  assert.equal(built.bytes['owner-instructions'], Buffer.byteLength('Keep it short\n\nUse pounds'))
  assert.deepEqual(
    built.manifest.map(one => [one.id, one.revision, one.restrictedTo]),
    [
      ['u1', 1, 'none'],
      ['u2', 4, 'none'],
      ['u3', 2, [A, B]]
    ]
  )
  // The item narrows the run by its own restriction.
  assert.deepEqual(built.restrictedTo, [A, B])
})

test('guidance from the rows, no document is opened', () => {
  const made = world({rows: [universe('u1', [{text: 'Keep it short', revision: 1, restrictedTo: 'none'}])]})
  assert.equal(of(made.build(), 'owner-instructions').length, 1)
  assert.deepEqual([made.opened, made.searched], [[], []])
})

test('A look-up with both a query and an ID is refused with invalid_input', () => {
  const made = world()
  for (const kind of ['tool', 'context'])
    assert.deepEqual(made.lookUp({kind, query: 'notes', id: 'notes.read'}), {ok: false, code: 'invalid_input'})
  assert.equal(made.searched.length, 0)
})

// One run as the journal keeps it: two calls with a step behind the first, and no launch.
function traced({usage, launches = []} = {}) {
  const made = world()
  const call = (seq, at, parts, settled) => ({
    seq,
    at,
    route: {type: 'api', model: 'alpha-1', id: 'SECRET-route'},
    purpose: 'reasoning-only',
    attempt: 1,
    parts,
    transportBytes: 900,
    settled
  })
  const calls = {
    c1: call(1, 1000, {wrapper: 300, other: 20}, {at: 1400, usage}),
    c2: call(5, 1500, {wrapper: 300, history: 80, other: 20}, null)
  }
  const launch = {
    attempt: 1,
    at: 2000,
    launch: {model: 'beta-1', goal: 'goal', capability: 'SECRET-capability'},
    settled: {at: 2600, usage}
  }
  const view = {
    run: id =>
      id === 'run_1' ? {id: 'run_1', turn: null, calls: launches.length ? [] : ['c1', 'c2'], launches} : undefined,
    call: key => calls[key],
    steps: () => [{seq: 3, required: false, title: 'SECRET-step'}],
    launch: () => launch,
    text: id => (id === 'goal' ? {text: 'SECRET-goal', bytes: 42} : null)
  }
  return made.context.trace(view, 'run_1')
}

test('A trace counts calls, steps and bytes and holds no text', () => {
  const [first, second, ...more] = traced()
  assert.deepEqual(more, [])
  assert.deepEqual([first.tools, second.tools], [1, 0])
  assert.deepEqual([first.assembledBytes, second.assembledBytes], [320, 400])
  assert.deepEqual([first.parts.wrapper, first.parts.other, first.parts.history], [300, 20, 0])
  assert.deepEqual([first.estimatedInput, first.ms, second.ms], [80, 400, null])
  assert.ok(!JSON.stringify([first, second]).includes('SECRET'), 'the trace holds text')
})

test('A trace shows the usage that the provider reported, or unknown', () => {
  const usage = {source: 'provider', input: 12, output: 3}
  const [reported, open] = traced({usage})
  assert.deepEqual([reported.provider, reported.source], [usage, 'provider'])
  assert.deepEqual([open.provider, open.source], ['unknown', 'unknown'])
  const [estimated] = traced({usage: {source: 'estimate', input: 12}})
  assert.deepEqual([estimated.provider, estimated.source], ['unknown', 'estimate'])
})

test('A machine run has a trace with the same fields and only the goal counted', () => {
  const [machine] = traced({launches: ['l1']})
  assert.deepEqual(Object.keys(machine), Object.keys(traced()[0]))
  assert.deepEqual([machine.routeClass, machine.phase, machine.model], ['machine-run', 'machine-run', 'beta-1'])
  assert.deepEqual([machine.assembledBytes, machine.tools, machine.ms], [42, 0, 600])
  assert.deepEqual(new Set(Object.values(machine.parts)), new Set([0]))
  assert.ok(!JSON.stringify(machine).includes('SECRET'), 'the trace holds text')
})

test('A model with a large context gets more than 64 KiB', () => {
  const made = world({rows: [note('large', {}, 'a'.repeat(300_000))]})
  const built = made.context.build(made.view, {
    run: 'now',
    requester: person,
    route: {id: 'route', revision: 1, host: A, context: 200_000},
    purpose: 'turn',
    text: 'sum it up',
    references: [ref('note', 'large')],
    continues: null,
    localOnly: false
  })
  assert.deepEqual(referenced(built), ['large'])
  assert.deepEqual(built.left, [])
})

test('a computer of another account gets nothing of the owner by itself, not even About Luma', () => {
  const built = world({rows: [universe('u1', {text: 'Keep it short', revision: 1})], owns: () => false}).build()
  assert.deepEqual(
    built.parts.filter(part => part.name === 'guidance' || part.name === 'knowledge'),
    []
  )
})
