import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {agentTools} from '../../hub/agent-tools.js'
import {filesKind} from '../../hub/products-files.js'
import {clock} from '../support/clock.js'
import {agent, registry} from '../support/gate.js'
import {tempFolder} from '../support/temp.js'

const hex = text => createHash('sha256').update(text).digest('hex')
const mine = 'account_1'
const chat = 'chat_1'
const requester = {account: {id: mine}, workspace: 'ws_1'}
const author = {kind: 'owner', id: mine, label: 'none'}

const file = (id, name, text, over = {}) => ({
  kind: 'file',
  id,
  revision: 1,
  title: name,
  account: mine,
  workspace: 'ws_1',
  author,
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe: 'none',
  status: 'known',
  operation: null,
  digest: null,
  body: {chat, name, text, sha: 'sha256:' + hex(text)},
  ...over
})

function setup(rows = [file('f_1', 'list.txt', 'milk\nbread\nmilk powder\n')], {run = null} = {}) {
  const tables = {files: new Map(rows.map(row => [row.id, row])), texts: new Map(), edits: new Map()}
  const view = {
    row: (table, id) => tables[table]?.get(id) ?? null,
    rows: table => [...(tables[table]?.values() ?? [])],
    text: id => tables.texts.get(id) ?? null,
    run: () => run
  }
  const kind = filesKind({clock: clock({at: 1000})})
  const read = (action, input, allowed = () => true) =>
    kind.read(view, {action, input: {chat, ...input}, requester, allowed})
  const command = (action, input, target) => ({
    operation: 'op_' + 'a'.repeat(32),
    digest: 'sha256:' + hex('d'),
    action,
    input: {chat, ...input},
    target,
    actor: {kind: 'coordinator', account: mine},
    workspace: 'ws_1',
    run: 'run_1'
  })
  const change = (action, input, target = {kind: 'chat', id: chat, revision: null}) =>
    kind.change(view, {
      command: command(action, input, target),
      item: target.kind === 'file' ? view.row('files', target.id) : null,
      author
    })
  const keep = answer => {
    for (const {table, id, value} of answer.changes) tables[table].set(id, value)
  }
  const precheck = (action, input, target) =>
    kind.precheck(view, {row: registry.action(action), input: {chat, ...input}, target, requester})
  return {kind, view, read, change, keep, precheck}
}

describe('files: a list by pages, read by range, search, verify against the stored bytes, an edit whose text stands twice is refused, a foreign chat is not_found, and no path of the disk is ever opened', () => {
  test('files: a list by pages', () => {
    const rows = Array.from({length: 300}, (_, n) => file('f_' + n, `note-${String(n).padStart(3, '0')}.txt`, 'x'))
    const {read} = setup(rows)
    const first = read('files.list', {})
    assert.ok(JSON.stringify(first.data).length <= 20000)
    assert.equal(first.omitted, 300 - first.data.length)
    assert.equal(first.data[0].value.name, 'note-000.txt')
    assert.deepEqual(first.data[0].value, {name: 'note-000.txt', bytes: 1, sha: 'sha256:' + hex('x')})
    const next = read('files.list', {cursor: first.cursor})
    assert.equal(next.data[0].value.name, `note-${String(first.data.length).padStart(3, '0')}.txt`)
    assert.equal(read('files.list', {cursor: 'no'}).at, 'cursor')
  })

  test('files: read by range', () => {
    const {read} = setup()
    const [item] = read('files.read', {file: 'f_1', from: 5, to: 10}).data
    assert.deepEqual(item.value, {name: 'list.txt', text: 'bread'})
    assert.equal(item.partial, true)
    assert.equal(item.omitted, 'milk\nbread\nmilk powder\n'.length - 5)
    assert.deepEqual(item.source, {kind: 'file', id: 'f_1', revision: 1, sha: item.source.sha})
  })

  test('files: search', () => {
    const {read} = setup()
    const found = read('files.search', {text: 'MILK'})
    assert.deepEqual(
      found.data.map(item => item.value),
      [
        {name: 'list.txt', line: 1, snippet: 'milk'},
        {name: 'list.txt', line: 3, snippet: 'milk powder'}
      ]
    )
    assert.deepEqual(read('files.search', {text: 'a.b'}).data, [])
  })

  test('files: verify against the stored bytes', () => {
    const {read} = setup()
    const good = read('files.verify', {file: 'f_1', sha256: hex('milk\nbread\nmilk powder\n')})
    assert.equal(good.data[0].value.matches, true)
    assert.equal(read('files.verify', {file: 'f_1', sha256: hex('milk')}).data[0].value.matches, false)
  })

  test('a foreign chat is not_found', () => {
    const {read, precheck} = setup([file('f_1', 'list.txt', 'x', {account: 'account_2'})])
    for (const [action, input] of [
      ['files.list', {}],
      ['files.read', {file: 'f_1'}],
      ['files.search', {text: 'x'}],
      ['files.verify', {file: 'f_1', sha256: hex('x')}]
    ])
      assert.deepEqual(read(action, input), {ok: false, code: 'not_found'}, action)
    const edit = {file: 'f_1', revision: 1, find: 'x', replace: 'y'}
    assert.equal(precheck('files.edit', edit, {kind: 'file', id: 'f_1', revision: 1}).code, 'not_found')
  })

  test('an edit whose text stands twice is refused, and so is one that stands nowhere', () => {
    const {change, precheck} = setup()
    for (const find of ['milk', 'eggs']) {
      assert.deepEqual(change('files.edit', edit({find}), target), {ok: false, code: 'invalid_input', at: 'find'}, find)
      assert.equal(precheck('files.edit', edit({find}), target).at, 'find', find)
    }
  })

  test('no path of the disk is ever opened', async () => {
    const {readFileSync} = await import('node:fs')
    const source = readFileSync(new URL('../../hub/products-files.js', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /node:fs|node:path|node:child_process/)
  })
})

test('files: a long text is cut inside the page and never inside a character', () => {
  const {read} = setup([file('f_1', 'long.txt', '\u{1f600}'.repeat(15000))])
  const answer = read('files.read', {file: 'f_1'})
  assert.ok(JSON.stringify(answer.data).length <= 20000)
  assert.ok(answer.data[0].value.text.isWellFormed())
  assert.equal(answer.data[0].partial, true)
})

test('a file with no text gives its name, kind, bytes and sha with partial true', () => {
  const bare = file('f_1', 'photo.png', '', {
    body: {chat, name: 'photo.png', kind: 'image', bytes: 9, sha: 'sha256:ab'}
  })
  const [item] = setup([bare]).read('files.read', {file: 'f_1'}).data
  assert.deepEqual(item.value, {name: 'photo.png', kind: 'image', bytes: 9, sha: 'sha256:ab'})
  assert.equal(item.partial, true)
})

test('what allowed refuses is left out, and a file of another chat is not_found', () => {
  const rows = [file('f_1', 'a.txt', 'x'), file('f_2', 'b.txt', 'x')]
  rows.push(file('f_3', 'c.txt', 'x', {body: {chat: 'chat_2', name: 'c.txt', text: 'x', sha: 'sha256:x'}}))
  const {read} = setup(rows)
  const open = row => row.id !== 'f_2'
  assert.deepEqual(
    read('files.list', {}, open).data.map(item => item.source.id),
    ['f_1']
  )
  for (const id of ['f_2', 'f_3', 'f_9']) assert.equal(read('files.read', {file: id}, open).code, 'not_found', id)
})

test('files.write makes one new row, which the reads then answer', () => {
  const {change, keep, read, kind, view} = setup()
  const made = change('files.write', {name: 'new.md', content: '# Hi\n'})
  assert.equal(made.ok, true)
  assert.equal(made.changes.length, 1)
  keep(made)
  const [{table, id, value}] = made.changes
  assert.deepEqual([table, value.kind, value.revision, value.body.chat], ['files', 'file', 1, chat])
  assert.deepEqual(read('files.read', {file: id}).data[0].value, {name: 'new.md', text: '# Hi\n'})
  assert.equal(kind.find(view, value.operation).target.id, id)
})

test('files.write refuses a name that is taken or that no file may have', () => {
  const {change, precheck} = setup()
  for (const name of ['LIST.txt', '../x.txt', '/etc/hosts', 'run.sh']) {
    const input = {name, content: 'x'}
    assert.deepEqual(change('files.write', input), {ok: false, code: 'invalid_input', at: 'name'}, name)
    assert.equal(precheck('files.write', input, {kind: 'chat', id: chat, revision: null}).at, 'name', name)
  }
})

test('what a restricted run writes keeps its restriction', () => {
  const {change} = setup([], {run: {restrictedTo: ['machine_1']}})
  const made = change('files.write', {name: 'n.txt', content: 'x'})
  assert.deepEqual(made.changes[0].value.restrictedTo, ['machine_1'])
})

const edit = over => ({file: 'f_1', revision: 1, find: 'bread', replace: 'rye', ...over})
const target = {kind: 'file', id: 'f_1', revision: 1}

test('files.edit replaces find under the revision it names', () => {
  const {change, keep, view} = setup()
  const made = change('files.edit', edit(), target)
  assert.equal(made.revision, 2)
  keep(made)
  const now = view.row('files', 'f_1')
  assert.equal(now.body.text, 'milk\nrye\nmilk powder\n')
  assert.equal(now.body.sha, 'sha256:' + hex(now.body.text))
})

test('an edit of a revision that the file has left is stale_revision', () => {
  const {change} = setup([file('f_1', 'list.txt', 'bread', {revision: 2})])
  assert.equal(change('files.edit', edit(), target).code, 'stale_revision')
})

const table = (name, text) => setup([file('f_t', name, text)])
const SALES = 'item,qty,note\napple,9,Fresh\nbanana,10,ripe\ncherry,100,\n'
const ask = (read, input) => read('data.query', {file: 'f_t', ...input})
const items = answer => answer.data.map(entry => entry.value.item)
const where = (column, op, value) => ({filters: [{column, op, value}]})

test('data.query filters by each of the seven ops, sorts numbers as numbers, gives the columns asked for, and counts in omitted what the limit left out', () => {
  const {read} = table('sales.csv', SALES)
  for (const [op, column, value, expected] of [
    ['eq', 'qty', 10, ['banana']],
    ['ne', 'qty', '10', ['apple', 'cherry']],
    ['lt', 'qty', 10, ['apple']],
    ['lte', 'qty', 10, ['apple', 'banana']],
    ['gt', 'qty', 10, ['cherry']],
    ['gte', 'qty', 10, ['banana', 'cherry']],
    ['contains', 'note', 'ri', ['banana']],
    ['contains', 'note', 'RI', []]
  ])
    assert.deepEqual(items(ask(read, where(column, op, value))), expected, op + ' ' + value)
  const sorted = ask(read, {sort: {column: 'qty', descending: true}, limit: 2, columns: ['item']})
  assert.deepEqual(
    sorted.data.map(entry => entry.value),
    [{item: 'cherry'}, {item: 'banana'}]
  )
  assert.equal(sorted.omitted, 1)
  assert.deepEqual([sorted.data[0].kind, sorted.data[0].source.id], ['row', 'f_t'])
  const two = {filters: [...where('qty', 'gt', 9).filters, ...where('note', 'contains', 'ri').filters]}
  assert.deepEqual(items(ask(read, two)), ['banana'])
})

test('data.query lets null equal null alone, and fit no other op', () => {
  const {read} = table('t.json', '[{"item":"a","note":null},{"item":"b","note":"null"}]')
  assert.deepEqual(items(ask(read, where('note', 'contains', 'nul'))), ['b'])
  assert.deepEqual(items(ask(read, where('note', 'lt', 'z'))), ['b'])
  assert.deepEqual(items(ask(read, where('note', 'ne', 'x'))), ['b'])
})

test('data.query keeps inside the page by whole rows', () => {
  const text = 'item\n' + Array.from({length: 900}, (_, n) => 'row number ' + n).join('\n') + '\n'
  const answer = ask(table('big.csv', text).read, {})
  assert.ok(JSON.stringify(answer.data).length <= 20000)
  assert.equal(answer.omitted, 900 - answer.data.length)
})

test('data.query refuses a table that is not valid at file, and an unknown column at its field', () => {
  assert.deepEqual(ask(table('bad.json', '{').read, {}), {ok: false, code: 'invalid_input', at: 'file'})
  assert.deepEqual(ask(table('list.txt', 'x').read, {}), {ok: false, code: 'invalid_input', at: 'file'})
  const {read} = table('sales.csv', SALES)
  for (const [input, at] of [
    [{columns: ['nope']}, 'columns'],
    [where('nope', 'eq', 1), 'filters'],
    [{sort: {column: 'nope'}}, 'sort']
  ])
    assert.deepEqual(ask(read, input), {ok: false, code: 'invalid_input', at}, at)
})

// Made up, and joined here so that no scan of a commit reads it as a real one.
const credential = ['sk', 'x'.repeat(24)].join('-')

test('data.query masks a column named like a secret and a cell that looks like one before it filters, so a filter on the hidden value finds nothing', () => {
  const {read} = table('keys.csv', `item,password,note\na,hunter2,${credential}\n`)
  const [row] = ask(read, {}).data
  assert.equal(row.value.password, '[redacted]')
  assert.ok(row.value.note.includes('[redacted]') && !row.value.note.includes('xxxx'))
  assert.deepEqual(ask(read, where('password', 'eq', 'hunter2')).data, [])
  assert.deepEqual(ask(read, where('note', 'contains', 'xxxx')).data, [])
})

test('files.write and files.edit store a text without what looks like a credential, with the bytes and the sha of what is stored, and say so in filtered', () => {
  const stored = (answer, name) => {
    const row = answer.changes[0].value
    const text = row.body.text
    assert.ok(!text.includes(credential), name)
    assert.ok(text.includes('[redacted]'), name)
    assert.equal(row.body.sha, 'sha256:' + hex(text))
    assert.deepEqual(answer.data[0].value, {name, bytes: Buffer.byteLength(text), sha: row.body.sha, filtered: true})
    assert.equal(answer.data[0].kind, 'file')
  }
  const {change} = setup()
  stored(change('files.write', {name: 'k.txt', content: 'use ' + credential}), 'k.txt')
  stored(change('files.edit', edit({replace: credential}), target), 'list.txt')
  assert.equal(change('files.write', {name: 'plain.txt', content: 'hi'}).data[0].value.filtered, false)
})

test('files.write and files.edit keep the limits of a chat', () => {
  const many = Array.from({length: 16}, (_, n) => file('f_' + n, n + '.txt', 'x'))
  assert.equal(setup(many).change('files.write', {name: 'more.txt', content: 'x'}).code, 'limit_reached')
  const full = Array.from({length: 4}, (_, n) => file('f_' + n, n + '.txt', 'a'.repeat(64 * 1024 - 1)))
  assert.equal(setup(full).change('files.write', {name: 'more.txt', content: 'abcde'}).code, 'limit_reached')
  const near = setup([file('f_1', 'a.txt', 'b'.repeat(64 * 1024))])
  const grow = near.change(
    'files.edit',
    edit({find: 'b'.repeat(64 * 1024), replace: 'c'.repeat(64 * 1024 + 1)}),
    target
  )
  assert.equal(grow.code, 'limit_reached')
})

const PAY = 'team,pay,who\nred,10,a\nblue,5,b\nred,30,c\n'
const values = answer => answer.data.map(entry => entry.value)

test('data.query counts, sums, averages and takes the smallest and the largest over every row that fits, not over a page or 500 rows, and groups in the order of the first row of each', () => {
  const big = 'n\n' + Array.from({length: 1000}, (_, n) => n + 1).join('\n') + '\n'
  const {read} = table('big.csv', big)
  for (const [aggregate, column, expected] of [
    ['count', undefined, 1000],
    ['sum', 'n', 500500],
    ['mean', 'n', 500.5],
    ['min', 'n', 1],
    ['max', 'n', 1000]
  ])
    assert.deepEqual(values(ask(read, {aggregate, column})), [{[aggregate]: expected}], aggregate)
  assert.deepEqual(values(ask(table('pay.csv', PAY).read, {aggregate: 'sum', column: 'pay', group_by: 'team'})), [
    {team: 'red', sum: 40},
    {team: 'blue', sum: 5}
  ])
})

test('data.query with sum of a column that is not all numbers, with columns beside aggregate, or with group_by alone is invalid_input at that field', () => {
  const {read} = table('pay.csv', PAY)
  assert.deepEqual(ask(read, {aggregate: 'sum', column: 'who'}), {ok: false, code: 'invalid_input', at: 'column'})
  assert.equal(ask(read, {aggregate: 'sum', column: 'pay', ...where('team', 'eq', 'none')}).at, 'column')
  const row = registry.action('data.query')
  const at = input => registry.validate(row, {chat, file: 'f_t', ...input}).at
  assert.equal(at({aggregate: 'count', columns: ['pay']}), 'columns')
  assert.equal(at({group_by: 'team'}), 'group_by')
  assert.equal(at({aggregate: 'sum'}), 'column')
  assert.equal(at({aggregate: 'count', column: 'pay'}), 'column')
  assert.equal(at({column: 'pay'}), 'column')
  assert.equal(at({aggregate: 'mean', column: 'pay', group_by: 'team'}), undefined)
})

test('data.query pages by cursor inside its limit, and omitted falls with each page', () => {
  const text = 'item\n' + Array.from({length: 900}, (_, n) => 'row number ' + n).join('\n') + '\n'
  const {read} = table('big.csv', text)
  const seen = []
  let cursor,
    omitted = 900
  do {
    const answer = ask(read, {limit: 700, cursor})
    assert.ok(answer.omitted < omitted)
    seen.push(...items(answer))
    ;({cursor, omitted} = {cursor: answer.cursor ?? undefined, omitted: answer.omitted})
  } while (cursor)
  assert.deepEqual([seen.length, seen.at(-1), omitted], [700, 'row number 699', 200])
  assert.equal(ask(read, {cursor: 'x'}).at, 'cursor')
})

const save = over => ({file: 'f_t', name: 'out.csv', ...over})

test('data.save writes the whole table of 1,000 rows as one new CSV or JSON file of the same chat, keeps withheld and the restriction of its source, and is read back by its bytes', () => {
  const text = 'n\n' + Array.from({length: 1000}, (_, n) => n).join('\n') + '\n'
  const source = file('f_t', 'big.csv', text, {withheld: true, restrictedTo: ['machine_1']})
  for (const name of ['out.csv', 'out.json']) {
    const {change, keep, kind, view} = setup([source])
    const made = change('data.save', save({name}))
    assert.equal(made.changes.length, 1, name)
    const [{value}] = made.changes
    assert.deepEqual([value.withheld, value.restrictedTo, value.body.chat], [true, ['machine_1'], chat])
    assert.equal(
      value.body.text,
      name === 'out.csv'
        ? text
        : JSON.stringify(
            text
              .trim()
              .split('\n')
              .slice(1)
              .map(n => ({n}))
          )
    )
    assert.equal(made.data[0].value.rows, 1000)
    keep(made)
    assert.deepEqual(kind.readBack(view, {operation: value.operation}), {revision: 1, sha: made.evidence.sha})
    assert.equal(made.data[0].value.sha, 'sha256:' + hex(value.body.text))
  }
})

test('data.save of a file of another chat is not_found, a name that stands is refused as files.write refuses it, and a connected agent is offered no such tool', () => {
  const other = file('f_o', 'o.csv', 'n\n1\n', {body: {chat: 'chat_2', name: 'o.csv', text: 'n\n1\n'}})
  const {change} = setup([file('f_t', 'pay.csv', PAY), other])
  assert.equal(change('data.save', save({file: 'f_o'})).code, 'not_found')
  assert.deepEqual(change('data.save', save({name: 'PAY.csv'})), {ok: false, code: 'invalid_input', at: 'name'})
  assert.equal(change('data.save', save({name: 'out.txt'})).at, 'name')
  const everything = {
    actions: new Set(registry.actions.map(row => row.id)),
    scopes: new Set(registry.actions.flatMap(row => [row.scope, row.second]))
  }
  const tools = registry.toolsFor(everything, 'local')
  assert.ok(!tools.some(tool => tool.actions.includes('data.save')))
  assert.equal(registry.schemaFor('data.save', everything, agent)?.name, 'data_save')
})

test("today's data.query still masks, counts and groups through the two moved functions", async t => {
  const tools = agentTools(tempFolder(t))
  const context = {self: 'device_1', chatId: '00000000-0000-4000-8000-000000000001'}
  await tools.run(context, 'files.write', {name: 'pay.csv', text: PAY})
  const run = async input => JSON.parse((await tools.run(context, 'data.query', {name: 'pay.csv', ...input})).text)
  assert.deepEqual(await run({aggregate: 'sum', column: 'pay', groupBy: 'team'}), [
    {team: 'red', sum: 40},
    {team: 'blue', sum: 5}
  ])
  assert.deepEqual(await run({aggregate: 'count'}), [{count: 3}])
  await assert.rejects(run({aggregate: 'sum', column: 'who'}))
  await assert.rejects(run({aggregate: 'count', select: ['pay']}))
})
