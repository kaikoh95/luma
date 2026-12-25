import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRegistry, registry, rowProblems, serverInstructions, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {doors, effects, proofs, scopes} from '../../hub/engine-contract.js'

// Rows and tools hold text for a model, so a check compares names, words, numbers and hashes only,
// and a failed one names the tool or the row and the field.
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const words = {effects, scopes, proofs, doors}
const rows = [...toolRows, ...todayRows]
const full = createRegistry(rows)
const grant = (ids, held = scopes) => ({actions: new Set(ids), scopes: new Set(held)})
const everything = grant(rows.map(row => row.id))
const tools = registry.toolsFor(everything, 'local')
const names = list => list.map(tool => tool.name)
const account = {id: 'a', standing: 'owner'}
const owner = {kind: 'coordinator', origin: 'none', account}
const origin = {connection: 'conn_a', grant: 1}
const connection = {kind: 'connection', origin, account}

const FIELDS = [
  'id',
  'version',
  'title',
  'line',
  'input',
  'result',
  'effect',
  'scope',
  'second',
  'target',
  'executors',
  'review',
  'timeoutMs',
  'cancel',
  'retry',
  'proof',
  'size',
  'limit',
  'exposure',
  'door',
  'family',
  'freeText'
]
const TOOLS = [
  'luma_status',
  'luma_check',
  'luma_stop',
  'luma_ask',
  'luma_steer',
  'luma_pause',
  'luma_continue',
  'chats_list',
  'chats_read',
  'files_list',
  'files_read',
  'files_search',
  'files_write',
  'files_edit',
  'files_verify',
  'math_calculate',
  'data_query',
  'machines_inspect',
  'apps_search',
  'shortcuts_list',
  'devices_run',
  'tasks_run',
  'notes_search',
  'notes_read',
  'diagrams_query',
  'notes_draft',
  'notes_save',
  'media_read',
  'web_read',
  'automations_list',
  'automations_read',
  'automations_draft',
  'automations_check',
  'automations_run',
  'goals_list',
  'schedules_list',
  'devices_list',
  'devices_unpair',
  'universe_search',
  'universe_read'
]
const DEVICES = [
  'timer',
  'launch',
  'volume',
  'window',
  'open_url',
  'browse',
  'maps',
  'clipboard',
  'reminder',
  'shortcut',
  'ask_ai',
  'session'
]

// A whole row of the form with words of this test.
const good = (over = {}) => ({
  id: 'things.read',
  version: 1,
  title: 'Read a thing',
  line: 'Reads one thing.',
  input: {
    type: 'object',
    properties: {thing: {type: 'string', maxLength: 64}},
    required: [],
    additionalProperties: false
  },
  result: {type: 'object', properties: {state: {type: 'string', maxLength: 16}}, required: ['state']},
  effect: 'read',
  scope: 'ask',
  second: 'none',
  target: 'none',
  executors: ['coordinator'],
  review: {connection: 'none', owner: 'none'},
  timeoutMs: 1000,
  cancel: 'none',
  retry: 'safe',
  proof: ['read_back'],
  size: 'usual',
  limit: 'live',
  exposure: {agent: 'typed-tool', models: 'all', reason: 'A test row.'},
  door: {local: 'yes', paired: 'yes', hosted: 'yes'},
  family: 'none',
  freeText: [],
  ...over
})
const without = (object, name) => Object.fromEntries(Object.entries(object).filter(([key]) => key !== name))
const problems = (...list) => rowProblems(list, words)
const one = (field, problem, id = 'things.read') => [{id, field, problem}]

test('every shipped row has every field of the form and no other', () => {
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), [...FIELDS].sort(), row.id)
})

test('every shipped row has a whole version from 1 and only known words for target, place, cancel, repeat, size and limit', () => {
  const known = {
    target: [
      'none',
      'machine',
      'provider',
      'note',
      'draft',
      'diagram',
      'media',
      'file',
      'chat',
      'automation',
      'tab',
      'universe-entry',
      'address',
      'run',
      'connection',
      'schedule',
      'goal'
    ],
    executors: ['coordinator', 'machine', 'provider', 'phone'],
    cancel: ['before-effect', 'relay-stop', 'none'],
    retry: ['safe', 'keyed', 'natural'],
    size: ['usual', 'large'],
    limit: ['live', 'cached', 'model']
  }
  for (const row of rows) {
    assert.ok(Number.isSafeInteger(row.version) && row.version >= 1, row.id + ' version')
    assert.ok(row.executors.length > 0, row.id + ' executors')
    for (const [field, list] of Object.entries(known))
      assert.ok(
        [row[field]].flat().every(word => list.includes(word)),
        row.id + ' ' + field
      )
  }
})

test('a row that lacks a field is reported as missing it', () => {
  assert.deepEqual(problems(good()), [])
  assert.deepEqual(problems(without(good(), 'version')), one('version', 'missing'))
  assert.deepEqual(problems(without(good(), 'freeText')), one('freeText', 'missing'))
})

test('a row with a field, a scope or a proof that is not known is reported as extra', () => {
  assert.deepEqual(problems(good({colour: 'red'})), one('colour', 'extra'))
  assert.deepEqual(problems(good({scope: 'all'})), one('scope', 'extra'))
  assert.deepEqual(problems(good({second: 'all'})), one('second', 'extra'))
  assert.deepEqual(problems(good({proof: ['guessed']})), one('proof', 'extra'))
})

test('a row with an unknown review word, an unknown or missing door, or an ID that stands twice is reported', () => {
  assert.deepEqual(problems(good({review: {connection: 'later', owner: 'none'}})), one('review', 'extra'))
  assert.deepEqual(problems(good({door: {...good().door, window: 'yes'}})), one('door', 'extra'))
  assert.deepEqual(problems(good({door: without(good().door, 'hosted')})), one('door', 'missing'))
  assert.deepEqual(problems(good(), good()), one('id', 'extra'))
})

test('a row whose effect is not one of the five is reported', () => {
  assert.deepEqual(problems(good({effect: 'delete'})), one('effect', 'two-effects'))
})

test('a row that does not say who it is offered to and why is reported', () => {
  const exposure = good().exposure
  for (const name of ['agent', 'models', 'reason'])
    assert.deepEqual(problems(good({exposure: without(exposure, name)})), one('exposure', 'no-exposure'), name)
})

test('two rows of one family with different effect or scope are reported, but for the two chat families', () => {
  const pair = (family, over) => problems(good({family}), good({family, id: 'things.other', ...over}))
  const mixes = one('family', 'family-mixes', 'things.other')
  assert.deepEqual(pair('things', {}), [])
  assert.deepEqual(pair('things', {effect: 'commit'}), mixes)
  assert.deepEqual(pair('things', {scope: 'status'}), mixes)
  assert.deepEqual(pair('chats_list', {scope: 'owner_chats:read'}), [])
  assert.deepEqual(pair('chats_read', {scope: 'owner_chats:read'}), [])
})

test('a schema that at its root joins several schemas or points to another one is reported', () => {
  for (const name of ['oneOf', 'anyOf', 'allOf', '$ref']) {
    const input = {...good().input, [name]: name === '$ref' ? '#/x' : []}
    assert.deepEqual(problems(good({input})), one('input', 'root-combinator'), name)
  }
})

test('a schema with a text of no stated length, or with a reference inside it, is reported', () => {
  const input = thing => ({...good().input, properties: {thing}})
  assert.deepEqual(problems(good({input: input({type: 'string'})})), one('input', 'missing'))
  assert.deepEqual(problems(good({input: input({type: 'array', items: {type: 'string'}})})), one('input', 'missing'))
  assert.deepEqual(problems(good({input: input({$ref: '#/x'})})), one('input', 'extra'))
})

test('an ID, a title or a line past its length is reported as too long', () => {
  const id = 'a'.repeat(40)
  assert.deepEqual(problems(good({id: id.slice(1), title: 't'.repeat(40), line: 'l'.repeat(160)})), [])
  assert.deepEqual(problems(good({id})), one('id', 'too-long', id))
  assert.deepEqual(problems(good({title: 't'.repeat(41)})), one('title', 'too-long'))
  assert.deepEqual(problems(good({line: 'l'.repeat(161)})), one('line', 'too-long'))
})

test('a row or a schema that is not there is reported and does not throw', () => {
  assert.deepEqual(problems(null), one('row', 'missing', 'none'))
  assert.deepEqual(problems(undefined), one('row', 'missing', 'none'))
  assert.deepEqual(problems(good({input: null})), one('input', 'missing'))
  assert.deepEqual(problems(good({result: undefined})), one('result', 'missing'))
})

test('a grant that holds everything is offered the 40 tools in their fixed order', () => {
  assert.deepEqual(names(tools), TOOLS)
})

// Contract R, THE 40 TOOLS AND THEIR FIELDS. A bare word is a type of which the table states no limit.
const chars = max => ['chars', max]
const bytes = max => ['bytes', max]
const int = (min, max) => ['int', min, max]
const list = (max, fields) => ['list', max, fields]
const revision = int(1)
const wait = int(0, 25)
const k = {key: 'string', separate_from: 'id'}
const references = list(undefined, ['kind', 'id', 'revision'])
const PATCH_OP = ['op', 'edge', 'node', 'keep', 'label', 'from', 'to', 'text']
const operation = {'operation!': 'id'}
const paged = {cursor: 'string', limit: int(1, 50)}
const span = {from: 'int', to: 'int'}
const TABLE = {
  luma_status: {since: 'int', include_text: 'bool'},
  luma_check: {operation: 'id', key: 'string', cursor: 'string', wait, include_text: 'bool'},
  luma_stop: operation,
  luma_ask: {
    'text!': bytes(500_000),
    chat: 'id',
    machine: 'id',
    references,
    answer_only: 'bool',
    local_only: 'bool',
    wait,
    ...k
  },
  luma_steer: {...operation, text: bytes(500_000), question: 'id', choice: 'id', ...k},
  luma_pause: operation,
  luma_continue: operation,
  chats_list: paged,
  chats_read: {'chat!': 'id', ...paged},
  files_list: {'chat!': 'id', cursor: 'string'},
  files_read: {'chat!': 'id', 'file!': 'id', ...span},
  files_search: {'chat!': 'id', 'text!': chars(200), cursor: 'string'},
  files_write: {'chat!': 'id', 'name!': chars(120), 'content!': bytes(500_000), ...k},
  files_edit: {
    'chat!': 'id',
    'file!': 'id',
    'revision!': revision,
    'find!': bytes(500_000),
    'replace!': bytes(500_000),
    ...k
  },
  files_verify: {'chat!': 'id', 'file!': 'id', 'sha256!': chars(64)},
  math_calculate: {'expression!': chars(1000)},
  data_query: {
    'chat!': 'id',
    'file!': 'id',
    columns: list(32),
    filters: list(16, ['column', 'op', 'value']),
    sort: 'object',
    limit: int(1, 1000),
    aggregate: ['enum', ['count', 'sum', 'mean', 'min', 'max']],
    column: chars(120),
    group_by: chars(120),
    cursor: 'string'
  },
  machines_inspect: {machine: 'id', cursor: 'string'},
  apps_search: {'machine!': 'id', text: chars(80), cursor: 'string'},
  shortcuts_list: {'machine!': 'id', cursor: 'string'},
  devices_run: {
    'machine!': 'id',
    'action!': ['enum', DEVICES],
    text: bytes(12288),
    address: chars(2000),
    app: chars(120),
    seconds: int(1, 86400),
    level: int(0, 100),
    position: ['enum'],
    name: chars(120),
    ...k
  },
  tasks_run: {
    'machine!': 'id',
    'provider!': 'id',
    'goal!': bytes(500_000),
    references,
    model: 'string',
    effort: 'string',
    mode: 'string',
    wait,
    ...k
  },
  notes_search: {'text!': chars(200), cursor: 'string'},
  notes_read: {'note!': 'id', revision, ...span},
  diagrams_query: {
    'note!': 'id',
    diagram: 'id',
    revision,
    'query!': ['enum', ['find', 'after', 'before', 'branches', 'path', 'reachable']],
    node: 'id',
    to: 'id',
    label: 'string',
    cursor: 'string'
  },
  notes_draft: {
    note: 'id',
    base_revision: revision,
    title: 'string',
    content: bytes(500_000),
    changes: list(64, PATCH_OP),
    ...k
  },
  notes_save: {'draft!': 'id', ...k},
  media_read: {'media!': 'id', ...span},
  web_read: {'address!': chars(495), ...k},
  automations_list: {cursor: 'string'},
  automations_read: {'automation!': 'id', revision},
  automations_draft: {
    'name!': chars(120),
    'steps!': list(32, ['title', 'instructions', 'machine', 'provider']),
    automation: 'id',
    base_revision: revision,
    ...k
  },
  automations_check: {automation: 'id', draft: 'id'},
  automations_run: {'automation!': 'id', 'revision!': revision, input: list(16, ['name', 'value']), references, ...k},
  goals_list: {goal: 'id', text: chars(200), cursor: 'string'},
  schedules_list: {schedule: 'id', text: chars(200), cursor: 'string'},
  devices_list: {text: chars(200)},
  devices_unpair: {devices: list(20), all: 'bool', ...k},
  universe_search: {universe: 'id', 'text!': chars(200), kind: 'string', limit: int(1, 20), cursor: 'string'},
  universe_read: {'universe!': 'id', 'entry!': 'id', revision}
}

const sorted = list => [...list].sort().join()
function holds(spec, schema) {
  const [form, a, b] = [spec].flat()
  if (form === 'id') return schema.type === 'string' && schema.maxLength === 64
  if (form === 'string') return schema.type === 'string'
  if (form === 'object') return schema.type === 'object'
  if (form === 'bool') return schema.type === 'boolean'
  if (form === 'int')
    return (
      schema.type === 'integer' &&
      (a === undefined || schema.minimum === a) &&
      (b === undefined || schema.maximum === b)
    )
  if (form === 'chars' || form === 'bytes')
    return (
      schema.type === 'string' &&
      schema.maxLength === a &&
      !!schema.description?.includes('bytes') === (form === 'bytes')
    )
  if (form === 'enum') return !!schema.enum && (a === undefined || sorted(schema.enum) === sorted(a))
  return (
    schema.type === 'array' &&
    schema.maxItems === a &&
    (b === undefined || sorted(Object.keys(schema.items.properties)) === sorted(b))
  )
}

test("each of the 40 tools has exactly the fields, required fields and limits of the contract's table", () => {
  assert.deepEqual(Object.keys(TABLE), TOOLS)
  const wrong = []
  for (const {name, inputSchema} of tools) {
    const fields = Object.keys(TABLE[name]).map(field => [field.replace('!', ''), field])
    if (sorted(Object.keys(inputSchema.properties)) !== sorted(fields.map(([field]) => field)))
      wrong.push(name + ' fields')
    const required = fields.filter(([, marked]) => marked.endsWith('!')).map(([field]) => field)
    if (sorted(inputSchema.required) !== sorted(required)) wrong.push(name + ' required')
    for (const [field, marked] of fields) {
      const schema = inputSchema.properties[field]
      if (schema && !holds(TABLE[name][marked], schema)) wrong.push(name + '.' + field)
    }
  }
  assert.deepEqual(wrong, [])
})

test('a connection with the scope status alone is offered three tools', () => {
  const offered = registry.toolsFor(grant(everything.actions, ['status']), 'local')
  assert.deepEqual(names(offered), ['luma_status', 'luma_check', 'luma_stop'])
})

test('a connection that may see status, ask Luma and look at machines is offered 21 tools', () => {
  const offered = registry.toolsFor(grant(everything.actions, ['status', 'ask', 'machines:read']), 'local')
  assert.equal(offered.length, 21)
  assert.deepEqual(names(offered), [...TOOLS.slice(0, 20), 'devices_list'])
})

test('a tool is offered only where the grant holds its action, its scope and its second scope', () => {
  const id = 'machines.inspect.providers'
  const offered = (ids, held) => registry.toolsFor(grant(ids, held), 'local').flatMap(tool => tool.actions)
  assert.deepEqual(offered([id], ['machines:read', 'tasks:run']), [id])
  assert.deepEqual(offered([], ['machines:read', 'tasks:run']), [])
  assert.deepEqual(offered([id], ['tasks:run']), [])
  assert.deepEqual(offered([id], ['machines:read']), [])
})

test('a tool whose row says no to a door is not offered through that door', () => {
  const rights = grant(['luma.status', 'notes.search'])
  const through = door => names(registry.toolsFor(rights, door))
  assert.deepEqual(through('local'), ['luma_status', 'notes_search'])
  assert.deepEqual(through('paired'), ['luma_status', 'notes_search'])
  assert.deepEqual(through('hosted'), ['luma_status'])
})

test('the same rights give the same tool list byte for byte, whatever the order of the grant', () => {
  const reversed = grant([...everything.actions].reverse(), [...scopes].reverse())
  for (const door of doors)
    assert.equal(hash(registry.toolsFor(reversed, door)), hash(registry.toolsFor(everything, door)), door)
})

test('a changed row changes the revision of the registry, and equal rows keep it', () => {
  const pair = [good(), good({id: 'things.other'})]
  const revisionOf = list => createRegistry(list).revision
  assert.equal(revisionOf(structuredClone(pair)), revisionOf(pair))
  assert.notEqual(revisionOf([pair[0], {...pair[1], line: 'Reads another thing.'}]), revisionOf(pair))
})

test('a registry cannot be changed, and a later change of the rows it was made from does not reach it', () => {
  const row = good()
  const made = createRegistry([row])
  row.title = 'Changed'
  row.input.properties.thing.maxLength = 1
  assert.equal(made.action('things.read').title, 'Read a thing')
  assert.equal(made.action('things.read').input.properties.thing.maxLength, 64)
  assert.throws(() => (made.revision = 'x'), TypeError)
  assert.throws(() => made.actions.push(good()), TypeError)
  assert.throws(() => (made.action('things.read').input.properties.thing.maxLength = 1), TypeError)
})

test('an ID that no row has finds no action, no schema and no pointer', () => {
  assert.equal(registry.action('no.such'), undefined)
  assert.equal(registry.schemaFor('no.such', grant(['no.such']), owner), null)
  assert.equal(registry.pointer('no.such'), null)
})

test('tool names are under 40 characters, descriptions under 500 and the server text under 512', () => {
  assert.deepEqual(names(tools.filter(tool => tool.name.length >= 40)), [])
  assert.deepEqual(names(tools.filter(tool => tool.description.length >= 500)), [])
  assert.ok(serverInstructions.length < 512, 'the server text is ' + serverInstructions.length + ' characters')
})

test("every text, list and number in a tool's input has a bound, and no other field is allowed", () => {
  const open = []
  const walk = (schema, path) => {
    const types = [schema.type].flat()
    const number = types.includes('integer') || types.includes('number')
    if (
      (types.includes('string') && !Number.isInteger(schema.maxLength)) ||
      // A list of references is as long as one call holds.
      (types.includes('array') && !path.endsWith('.references') && !Number.isInteger(schema.maxItems)) ||
      (number && !(Number.isFinite(schema.minimum) && Number.isFinite(schema.maximum))) ||
      (types.includes('object') && schema.additionalProperties !== false)
    )
      open.push(path)
    for (const [name, child] of Object.entries(schema.properties ?? {})) walk(child, path + '.' + name)
    if (schema.items) walk(schema.items, path + '.items')
  }
  for (const tool of tools) walk(tool.inputSchema, tool.name)
  assert.deepEqual(open, [])
})

const KEYED = [
  'luma_ask',
  'luma_steer',
  'files_write',
  'files_edit',
  'devices_run',
  'tasks_run',
  'notes_draft',
  'notes_save',
  'web_read',
  'automations_draft',
  'automations_run',
  'devices_unpair'
]

test('a tool whose action needs a key offers it with separate_from, and no tool requires a key', () => {
  assert.deepEqual(names(tools.filter(tool => tool.actions.some(id => registry.action(id).retry === 'keyed'))), KEYED)
  assert.deepEqual(names(tools.filter(tool => tool.inputSchema.required.includes('key'))), [])
  assert.deepEqual(names(tools.filter(tool => 'separate_from' in tool.inputSchema.properties)), KEYED)
})

test('the fields separate_from, answer_only and include_text are explained in each tool that has them', () => {
  const having = {separate_from: KEYED, answer_only: ['luma_ask'], include_text: ['luma_status', 'luma_check']}
  for (const [field, expected] of Object.entries(having)) {
    const found = tools.filter(tool => field in tool.inputSchema.properties)
    assert.deepEqual(names(found).sort(), [...expected].sort(), field)
    assert.deepEqual(names(found.filter(tool => !tool.description.includes(field))), [], field)
  }
})

test('a family tool has one title for the whole family, whatever is granted', () => {
  const families = {
    chats_list: ['chats.list.own', 'chats.list.owner'],
    chats_read: ['chats.read.own', 'chats.read.owner'],
    machines_inspect: ['machines.inspect', 'machines.inspect.providers'],
    devices_run: ['devices.run.timer', 'devices.run.session'],
    notes_draft: ['notes.draft.new', 'notes.draft.change']
  }
  for (const [name, ids] of Object.entries(families)) {
    const title = tools.find(tool => tool.name === name).title
    for (const id of ids) {
      const [alone] = registry.toolsFor(grant([id]), 'local')
      assert.ok(alone.name === name && alone.title === title, name + ' title with ' + id + ' alone')
    }
  }
})

test('a tool is marked read-only only where every action behind it is a read, and no tool is marked destructive', () => {
  const marked = tools.filter(tool => tool.annotations.readOnlyHint)
  assert.ok(marked.length > 0)
  assert.deepEqual(names(marked.filter(tool => tool.actions.some(id => registry.action(id).effect !== 'read'))), [])
  assert.deepEqual(names(tools.filter(tool => tool.annotations.destructiveHint !== false)), [])
})

test('every field named as free text is an input field of its row', () => {
  const stray = rows.flatMap(row =>
    row.freeText.filter(field => !Object.hasOwn(row.input.properties, field)).map(field => row.id + '.' + field)
  )
  assert.deepEqual(stray, [])
})

test('the summary for a model holds ID, title and line, and no schema', () => {
  const summary = full.summaryFor(everything, owner)
  assert.ok(summary.length > 0)
  for (const item of summary) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'line', 'title'])
    const row = full.action(item.id)
    assert.ok(item.title === row.title, item.id + ' title')
    assert.ok(item.line === row.line, item.id + ' line')
  }
})

test('a model gets the schema of an action only where the action is granted and offered to it', () => {
  const schema = (id, ids, requester) => full.schemaFor(id, grant(ids), requester)
  assert.deepEqual(schema('notes.search', ['notes.search'], connection)?.actions, ['notes.search'])
  assert.ok(schema('notes.search', [], connection) === null, 'not granted')
  assert.ok(schema('luma.status', ['luma.status'], owner) === null, 'granted, offered to no model')
  assert.ok(schema('luma.navigate', ['luma.navigate'], connection) === null, 'granted, not offered to a connection')
})

test("an action for the owner's own turns is offered to the owner alone, and to no run with a connection behind it", () => {
  const id = 'luma.navigate'
  const offered = requester => [
    full.summaryFor(grant([id]), requester).length,
    full.schemaFor(id, grant([id]), requester) !== null
  ]
  assert.equal(full.action(id).exposure.models, 'owner-turns')
  assert.deepEqual(offered(owner), [1, true])
  assert.deepEqual(offered({kind: 'run', origin: 'none', account}), [1, true])
  assert.deepEqual(offered(connection), [0, false])
  assert.deepEqual(offered({kind: 'run', origin, account}), [0, false])
  assert.deepEqual(offered({kind: 'web', origin: 'none', account: {id: 'b', standing: 'member'}}), [0, false])
})

test('the seven control rows are offered to no model and stay tools', () => {
  const control = ['status', 'check', 'stop', 'ask', 'steer', 'pause', 'continue'].map(word => 'luma.' + word)
  const rights = grant(control)
  assert.deepEqual(full.summaryFor(rights, owner), [])
  for (const id of control) assert.ok(full.schemaFor(id, rights, owner) === null, id)
  assert.deepEqual(
    full
      .toolsFor(rights, 'local')
      .flatMap(tool => tool.actions)
      .sort(),
    [...control].sort()
  )
})

test('rows for a person stand after the tools', () => {
  const agents = full.actions.map(row => row.exposure.agent)
  assert.ok(agents.includes('person'))
  assert.ok(agents.lastIndexOf('typed-tool') < agents.indexOf('person'))
})

test('undo of a saved change is a row, is no tool and is offered to no connection', () => {
  const rights = grant(['notes.undo'])
  assert.equal(registry.action('notes.undo')?.effect, 'commit')
  for (const door of doors) assert.deepEqual(names(registry.toolsFor(rights, door)), [], door)
  assert.deepEqual(registry.summaryFor(rights, connection), [])
  assert.ok(registry.schemaFor('notes.undo', rights, connection) === null, 'notes.undo has a schema')
})

test('the row of the device note points to the note draft, and no other row points anywhere', () => {
  const pointing = full.actions.filter(row => full.pointer(row.id) !== null)
  assert.deepEqual(
    pointing.map(row => [row.id, full.pointer(row.id)]),
    [['devices.run.note', 'noteDraft']]
  )
})

test('each device action has its own row, which takes its own action word and says whether a machine or a phone does it', () => {
  const machine = ['machine'],
    either = ['machine', 'phone'],
    phone = ['phone']
  const does = {
    timer: either,
    launch: machine,
    volume: machine,
    window: machine,
    open_url: either,
    browse: machine,
    maps: either,
    clipboard: either,
    reminder: phone,
    shortcut: machine,
    ask_ai: phone,
    session: machine,
    note: either
  }
  const found = toolRows.filter(row => row.id.startsWith('devices.run.'))
  assert.deepEqual(found.map(row => row.id).sort(), [...DEVICES, 'note'].map(type => 'devices.run.' + type).sort())
  for (const [type, executors] of Object.entries(does)) {
    const row = registry.action('devices.run.' + type)
    assert.deepEqual(row.input.properties.action.enum, [type], type)
    assert.deepEqual(row.executors, executors, type)
  }
})

test('for a connection, asking, tasks, workflows, saves and web pages wait for a press; drafts, other reads and steers do not', () => {
  // connection/owner
  const reviewed = {
    'press/none': ['luma.ask', 'notes.save', 'web.read'],
    'press/when-asked': ['tasks.run', 'automations.run', 'devices.unpair'],
    'press/today': DEVICES.map(type => 'devices.run.' + type),
    'person/today': ['devices.run.note'],
    'person/none': ['notes.undo', 'goals.change'],
    'none/when-asked': ['notes.draft.new', 'notes.draft.change'],
    'none/none': [
      'devices.list',
      'luma.status',
      'luma.check',
      'luma.stop',
      'luma.steer',
      'luma.pause',
      'luma.continue',
      'chats.list.own',
      'chats.list.owner',
      'chats.read.own',
      'chats.read.owner',
      'files.list',
      'files.read',
      'files.search',
      'files.write',
      'files.edit',
      'files.verify',
      'math.calculate',
      'data.query',
      'machines.inspect',
      'machines.inspect.providers',
      'apps.search',
      'shortcuts.list',
      'notes.search',
      'notes.read',
      'diagrams.query',
      'media.read',
      'automations.list',
      'automations.read',
      'automations.draft',
      'automations.check',
      'goals.list',
      'schedules.list',
      'universe.search',
      'universe.read'
    ]
  }
  const expected = Object.entries(reviewed).flatMap(([review, ids]) => ids.map(id => id + ' ' + review))
  const actual = toolRows.map(row => row.id + ' ' + row.review.connection + '/' + row.review.owner)
  assert.deepEqual(actual.sort(), expected.sort())
})

const answer = (id, input) => registry.validate(registry.action(id), input)
const refused = at => ({ok: false, code: 'invalid_input', at})
const file = {chat: 'c', name: 'a.txt', content: 'x'}

test('an input with an unknown field, a wrong type or a value out of bounds is refused with its field', () => {
  assert.equal(answer('chats.list.own', {limit: 50}).ok, true)
  // A name from outside is never repeated, so an unknown field is refused at the object that holds it.
  assert.deepEqual(answer('chats.list.own', {colour: 'red'}), refused('input'))
  assert.deepEqual(answer('chats.list.own', {limit: '5'}), refused('limit'))
  assert.deepEqual(answer('chats.list.own', {limit: 51}), refused('limit'))
  assert.deepEqual(answer('chats.list.own', {limit: 0}), refused('limit'))
  const filters = [{column: 'a', op: 'like', value: 1}]
  assert.deepEqual(answer('data.query', {chat: 'c', file: 'f', filters}), refused('filters.0.op'))
})

test('a text with too many bytes is refused, also when it has few enough characters', () => {
  assert.equal(answer('files.write', {...file, content: 'é'.repeat(250_000)}).ok, true)
  assert.deepEqual(answer('files.write', {...file, content: 'é'.repeat(250_001)}), refused('content'))
})

test('an input that lacks a required field is refused with the name of that field', () => {
  assert.deepEqual(answer('files.write', without(file, 'content')), refused('content'))
  assert.deepEqual(answer('files.write', without(file, 'chat')), refused('chat'))
})

test('a missing key is no fault of the input', () => {
  assert.equal(answer('files.write', file).ok, true)
})

test('a key, a wait or a separate_from inside a command is refused, and a check may name a key', () => {
  assert.deepEqual(answer('files.write', {...file, key: 'k'.repeat(22)}), refused('key'))
  assert.deepEqual(answer('files.write', {...file, separate_from: 'op_a'}), refused('separate_from'))
  assert.deepEqual(answer('luma.ask', {text: 'Hello', wait: 1}), refused('wait'))
  assert.deepEqual(answer('luma.check', {operation: 'op_a', wait: 1}), refused('wait'))
  assert.equal(answer('luma.check', {key: 'k'.repeat(22)}).ok, true)
})

test('a check of a request names an operation or a key, and never both or neither', () => {
  const key = 'k'.repeat(22)
  assert.equal(answer('luma.check', {operation: 'op_a'}).ok, true)
  assert.equal(answer('luma.check', {key}).ok, true)
  assert.equal(answer('luma.check', {operation: 'op_a', key}).ok, false)
  assert.equal(answer('luma.check', {}).ok, false)
})

test('a check of a workflow names a workflow or a draft, and never both or neither', () => {
  assert.equal(answer('automations.check', {automation: 'a'}).ok, true)
  assert.equal(answer('automations.check', {draft: 'd'}).ok, true)
  assert.equal(answer('automations.check', {automation: 'a', draft: 'd'}).ok, false)
  assert.equal(answer('automations.check', {}).ok, false)
})

test('a draft without a note and without a title is refused', () => {
  assert.equal(answer('notes.draft.new', {title: 'A title'}).ok, true)
  assert.equal(answer('notes.draft.new', {content: 'x'}).ok, false)
  assert.equal(answer('notes.draft.change', {base_revision: 1, content: 'x'}).ok, false)
})

test('a steer holds a text alone, or a question with a choice', () => {
  const steer = input => answer('luma.steer', {operation: 'op_a', ...input}).ok
  assert.equal(steer({text: 'Shorter'}), true)
  assert.equal(steer({question: 'q', choice: 'c'}), true)
  assert.equal(steer({text: 'Shorter', question: 'q', choice: 'c'}), false)
  assert.equal(steer({text: 'Shorter', choice: 'c'}), false)
  assert.equal(steer({question: 'q'}), false)
  assert.equal(steer({choice: 'c'}), false)
  assert.equal(steer({}), false)
})

test('each note change takes the fields of its own kind and no other', () => {
  const change = item => answer('notes.draft.change', {note: 'n', base_revision: 1, changes: [item]})
  const node = {id: 'b', label: 'B', shape: 'box'}
  const kinds = [
    {op: 'split-edge', edge: 'e', node, keep: 'first'},
    {op: 'set-label', node: 'a', label: 'A'},
    {op: 'replace-text', from: 'a', to: 'b', text: 'c'},
    {op: 'append', text: 'c'}
  ]
  for (const item of kinds) {
    assert.equal(change(item).ok, true, item.op)
    for (const name of Object.keys(item).filter(name => name !== 'op'))
      assert.deepEqual(change(without(item, name)), refused('changes.0.' + name), item.op + ' without ' + name)
  }
  assert.deepEqual(change({...kinds[3], label: 'A'}), refused('changes.0.label'))
  assert.deepEqual(change({...kinds[1], edge: 'e'}), refused('changes.0.edge'))
  assert.deepEqual(change({...kinds[0], node: 'a'}), refused('changes.0.node'))
  assert.deepEqual(change({...kinds[1], node}), refused('changes.0.node'))
})

const page = address => answer('web.read', {address})

test('a web address with a query, a fragment, a port, a name, a password or no https is refused', () => {
  assert.equal(page('https://example.com/a').ok, true)
  for (const address of [
    'https://example.com/a?q=1',
    'https://example.com/a?',
    'https://example.com/a#part',
    'https://example.com:8443/a',
    'https://someone@example.com/a',
    'https://:secret@example.com/a',
    'http://example.com/a'
  ])
    assert.deepEqual(page(address), refused('address'), address)
})

test('a web address that a parser would write otherwise is refused, but for host case and a missing last slash', () => {
  assert.equal(page('https://Example.COM/A').ok, true)
  assert.equal(page('https://example.com').ok, true)
  for (const address of [
    'HTTPS://example.com/',
    'https://example.com:443/',
    'https://example.com/a/../b',
    'https://example.com/a b',
    'https://münchen.example/',
    'https:example.com'
  ])
    assert.deepEqual(page(address), refused('address'), address)
})

const target = (id, input) => registry.targetOf(registry.action(id), input)

test('the target of an action is the item that its input names, with the revision given', () => {
  assert.deepEqual(target('notes.read', {note: 'n', revision: 3}), {kind: 'note', id: 'n', revision: 3})
  assert.deepEqual(target('files.read', {chat: 'c', file: 'f'}), {kind: 'file', id: 'f', revision: null})
  assert.deepEqual(target('universe.read', {universe: 'u', entry: 'e'}), {
    kind: 'universe-entry',
    id: 'e',
    revision: null
  })
  assert.deepEqual(target('notes.draft.change', {note: 'n', base_revision: 2}), {kind: 'note', id: 'n', revision: 2})
})

test('a save acts on its draft, a diagram question on its note, and a machine task on its machine', () => {
  assert.deepEqual(target('notes.save', {draft: 'd'}), {kind: 'draft', id: 'd', revision: null})
  assert.deepEqual(target('diagrams.query', {note: 'n', diagram: 'g', revision: 5, query: 'find'}), {
    kind: 'note',
    id: 'n',
    revision: 5
  })
  assert.deepEqual(target('tasks.run', {machine: 'm', provider: 'p', goal: 'g'}), {
    kind: 'machine',
    id: 'm',
    revision: null
  })
})

test('a new note and a new workflow have the target new, and an action on nothing has the target none', () => {
  assert.deepEqual(target('notes.draft.new', {title: 't'}), {kind: 'note', id: 'new', revision: null})
  assert.deepEqual(target('automations.draft', {name: 'w', steps: []}), {
    kind: 'automation',
    id: 'new',
    revision: null
  })
  assert.deepEqual(target('math.calculate', {expression: '1+1'}), {kind: 'none', id: 'none', revision: null})
})

test('the target of a web address is its digest and never the address', () => {
  const address = 'https://example.com/private-page'
  const digest = createHash('sha256').update(address, 'utf8').digest('base64url').slice(0, 32)
  assert.deepEqual(target('web.read', {address}), {kind: 'address', id: 'addr_' + digest, revision: null})
})

test("schedules.change and goals.change name their schedule or goal as the target, and a new one is 'new'", () => {
  const full = createRegistry(rows)
  const target = (id, input) => full.targetOf(full.action(id), input)
  const named = (kind, id) => ({kind, id, revision: null})
  assert.deepEqual(target('schedules.change', {op: 'edit', schedule: 's'}), named('schedule', 's'))
  assert.deepEqual(target('schedules.change', {op: 'create'}), named('schedule', 'new'))
  assert.deepEqual(target('goals.change', {op: 'stop', goal: 'g'}), named('goal', 'g'))
  assert.deepEqual(target('goals.change', {op: 'create'}), named('goal', 'new'))
  assert.deepEqual(target('workflows.activate', {schedule: 's', on: true}), named('schedule', 's'))
  assert.deepEqual(target('workflows.save', {name: 'w'}), named('automation', 'new'))
})
