// Contract 5.15, 3: a result in its fitting form. Every value is plain data copied from the contract. The client,
// the shell and the preview only record what they are asked.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {choose, draw, propose, saveToNote, toCsv, validate, viewer} from '../../web/chat-present.js'
import {fakeDocument, flush} from './dom.js'

const cite = (id, title, more = {}) => ({
  id,
  kind: 'note',
  title,
  machine: null,
  revision: 3,
  sha: null,
  at: null,
  ...more
})
const SOURCES = [cite('cite_a', 'Sales 2024'), cite('cite_b', 'Sales 2025')]
const present = (more = {}) => ({
  v: 1,
  component: 'bar',
  title: 'Sales by region',
  columns: [
    {name: 'Region', type: 'text', unit: null},
    {name: 'Sales', type: 'number', unit: 'USD'}
  ],
  rows: [
    ['North', 1200],
    ['South', 950]
  ],
  sources: [0, 1],
  reference: null,
  revision: 7,
  omitted: 0,
  ...more
})
const ANSWER = 'North sold 1,200 USD and South sold 950 USD.'
const fence = value => JSON.stringify(value)
const noteReference = (more = {}) => ({
  v: 1,
  kind: 'note',
  workspace: null,
  id: 'note_1',
  universe: null,
  revision: 4,
  sub: null,
  label: 'Trip plan',
  ...more
})

// A page with a host, a clipboard and the app's bridge for a saved file. Each only records.
function page() {
  const document = fakeDocument()
  const host = document.createElement('div')
  document.body.append(host)
  const copied = []
  const saved = []
  document.defaultView.navigator = {clipboard: {writeText: async text => void copied.push(text)}}
  document.defaultView.webkit = {messageHandlers: {lumaMedia: {postMessage: async message => saved.push(message) > 0}}}
  return {document, host, copied, saved}
}
// A shell whose every way out counts.
function countingShell(blocks = {}) {
  const calls = []
  const count =
    name =>
    (...given) =>
      void calls.push([name, ...given])
  const engine = {ask: count('ask'), call: count('call'), follow: count('follow'), answer: count('answer')}
  const shell = {
    engine,
    today: count('today'),
    go: count('go'),
    toast: count('toast'),
    modal: count('modal'),
    blocks: {draw: (host, item) => blocks[item.kind]?.(host, item) ?? null}
  }
  return {shell, calls}
}
const texts = (root, selector) => root.querySelectorAll(selector).map(node => node.textContent.trim())
const shown = (root, selector) =>
  root.querySelectorAll(selector).filter(node => !node.closest('[data-off]') && !hiddenUp(node))
const hiddenUp = node => !!node && (node.hidden || hiddenUp(node.parentNode))
const named = (root, word) => root.querySelectorAll('button').find(button => button.textContent.trim().startsWith(word))

test('each rule of validate alone: unknown version, component and field, a wrong and a missing unit, too many rows, markup in a cell', () => {
  const good = validate(present(), {sources: SOURCES})
  assert.deepEqual(good, {ok: true, value: present()})
  const why = more => validate(present(more), {sources: SOURCES})
  assert.deepEqual(why({v: 2}), {ok: false, why: 'version'})
  assert.deepEqual(why({component: 'pie'}), {ok: false, why: 'component'})
  assert.deepEqual(why({script: 'x'}), {ok: false, why: 'field'})
  const {omitted, ...short} = present()
  assert.deepEqual(validate(short, {sources: SOURCES}), {ok: false, why: 'field'}, String(omitted))
  const units = unit => [present().columns[0], {name: 'Sales', type: 'number', unit}]
  assert.deepEqual(why({columns: units(5)}), {ok: false, why: 'unit'})
  assert.deepEqual(why({columns: units('')}), {ok: false, why: 'unit'})
  assert.deepEqual(why({columns: units(null)}), {ok: false, why: 'unit'})
  // A table needs no unit.
  assert.equal(why({component: 'table', columns: units(null)}).ok, true)
  const many = count => Array.from({length: count}, (_, row) => [`r${row}`, row])
  assert.equal(why({component: 'table', rows: many(500)}).ok, true)
  assert.deepEqual(why({component: 'table', rows: many(501)}), {ok: false, why: 'rows'})
  const thirteen = Array.from({length: 13}, (_, column) => ({name: `c${column}`, type: 'text', unit: null}))
  assert.deepEqual(why({component: 'table', columns: thirteen, rows: []}), {ok: false, why: 'columns'})
  assert.deepEqual(why({component: 'table', rows: [['x'.repeat(66000), 1]]}), {ok: false, why: 'bytes'})
  assert.deepEqual(why({rows: [['North', Number.POSITIVE_INFINITY]]}), {ok: false, why: 'cell'})
  assert.deepEqual(why({rows: [['North', {}]]}), {ok: false, why: 'cell'})
  assert.deepEqual(why({rows: [['North', '1200']]}), {ok: false, why: 'cell'})
  assert.deepEqual(why({sources: [2]}), {ok: false, why: 'sources'})
  // A line has a time column first.
  assert.deepEqual(why({component: 'line'}), {ok: false, why: 'columns'})
  assert.equal(
    why({
      component: 'line',
      columns: [{name: 'Year', type: 'time', unit: null}, present().columns[1]],
      rows: [['2024', 1]]
    }).ok,
    true
  )

  // Markup in a cell is valid, and it is text.
  const markup = '<img src=x onerror=alert(1)><script>alert(2)</script>'
  const kept = why({rows: [[markup, 1]]})
  assert.equal(kept.ok, true)
  const {host} = page()
  draw(host, kept.value, {sources: SOURCES})
  assert.ok(texts(host, 'th').includes(markup))
  assert.deepEqual(host.querySelectorAll('img,script'), [])
})

test('no data shows No data, null shows Unknown and never 0, a cut list says what is left out and where it comes from', () => {
  const empty = page()
  draw(empty.host, present({rows: []}), {sources: SOURCES})
  assert.ok(texts(empty.host, 'p').includes('No data'))
  assert.deepEqual(empty.host.querySelectorAll('table,svg'), [])

  const unknown = page()
  draw(
    unknown.host,
    present({
      rows: [
        ['North', 1200],
        ['South', null]
      ]
    }),
    {sources: SOURCES}
  )
  assert.deepEqual(texts(unknown.host, 'td'), ['1200', 'Unknown'])
  const marks = unknown.host.querySelectorAll('[data-row]').filter(mark => mark.dataset.row === '1')
  assert.deepEqual(
    marks.map(mark => mark.tag),
    ['text']
  )
  assert.match(marks[0].textContent, /South, Sales: Unknown/)
  assert.equal(unknown.host.querySelectorAll('rect').filter(mark => mark.dataset.row).length, 1)
  assert.equal(toCsv(present({rows: [['South', null]]})), 'Region,Sales (USD)\r\nSouth,\r\n')

  const cut = page()
  draw(cut.host, present({omitted: 40}), {sources: SOURCES})
  assert.ok(texts(cut.host, 'p').includes('40 more rows are left out. They are in: Sales 2024, Sales 2025.'))
})

test('a value of a proposal that stands in no source and not in the answer is refused, and its table shows', () => {
  const evidence = {answer: ANSWER, sources: SOURCES, results: []}
  assert.deepEqual(propose(fence(present()), evidence), {ok: true, value: present()})
  // The text of the fence itself is no evidence.
  const invented = present({
    rows: [
      ['North', 1200],
      ['South', 4000]
    ]
  })
  const answer = `${ANSWER}\n\n\`\`\`luma-view\n${fence(invented)}\n\`\`\`\n`
  const refused = propose(fence(invented), {...evidence, answer})
  assert.deepEqual(refused, {ok: false, why: 'untraced', value: {...invented, component: 'table'}})
  // What a source holds counts as well as the answer.
  const read = [SOURCES[0], {...SOURCES[1], text: 'South: 4,000 USD'}]
  assert.equal(propose(fence(invented), {...evidence, sources: read}).ok, true)

  const {host, document} = page()
  const panel = document.createElement('div')
  panel.append(document.createElement('pre'))
  host.append(panel)
  viewer({answer: () => answer, sources: SOURCES}).view(panel, fence(invented))
  assert.deepEqual(panel.querySelectorAll('svg'), [])
  assert.deepEqual(texts(panel, 'td'), ['1200', '4000'])
  const line = 'A value of this view stands in no source and not in the answer. The table is shown.'
  assert.deepEqual(texts(panel, '.luma-view-refused'), [line])
})

test('chart and table hold the same values, units and sources. Copy, CSV, toggle and sources by keyboard, with a name for a screen reader', async () => {
  const {host, copied, saved} = page()
  const opened = []
  const value = present({
    columns: [...present().columns, {name: 'Returns', type: 'number', unit: 'USD'}],
    rows: [
      ['North', 1200, 30],
      ['South', 950, null]
    ]
  })
  draw(host, value, {sources: SOURCES, preview: source => opened.push(source)})

  // Every mark of the chart says the cell of the table at its row and column.
  const cells = host
    .querySelectorAll('tr')
    .slice(1)
    .map(row => row.querySelectorAll('th,td').map(cell => cell.textContent))
  const marks = host.querySelectorAll('[data-row]')
  assert.equal(marks.length, 4)
  for (const mark of marks) {
    const [row, column] = [Number(mark.dataset.row), Number(mark.dataset.column)]
    const said = cells[row][column] === 'Unknown' ? 'Unknown' : `${cells[row][column]} USD`
    assert.equal(mark.querySelector('title').textContent, `${cells[row][0]}, ${value.columns[column].name}: ${said}`)
  }
  assert.deepEqual(texts(host, 'tr')[0].split(/\s{2,}| (?=[A-Z])/), ['Region', 'Sales (USD)', 'Returns (USD)'])
  assert.match(
    host.querySelector('svg').getAttribute('aria-label'),
    /^Bar chart of Sales by region: Sales, Returns in USD, by Region\./
  )
  assert.equal(host.querySelector('svg').getAttribute('role'), 'img')

  // The toggle: one of the two shows, and both buttons say which.
  const [chart, table] = [named(host, 'Chart'), named(host, 'Table')]
  const pressed = () => [chart, table].map(button => button.getAttribute('aria-pressed'))
  assert.deepEqual(pressed(), ['true', 'false'])
  assert.equal(shown(host, 'svg').length > 0, true)
  assert.equal(shown(host, 'table').length, 0)
  table.click()
  assert.deepEqual(pressed(), ['false', 'true'])
  assert.equal(shown(host, 'svg').length, 0)
  assert.equal(shown(host, 'table').length, 1)
  assert.equal(host.querySelector('table').getAttribute('aria-label'), 'Table: Sales by region')

  // Every control is a button with a name, which a key reaches and presses.
  for (const button of host.querySelectorAll('button')) {
    assert.equal(button.type, 'button')
    assert.equal(button.disabled, false)
    assert.ok((button.getAttribute('aria-label') ?? button.textContent).trim())
  }
  named(host, 'Copy').click()
  await flush()
  assert.deepEqual(copied, ['Region\tSales (USD)\tReturns (USD)\nNorth\t1200\t30\nSouth\t950\tUnknown'])
  assert.deepEqual(texts(host, '.luma-view-status'), ['Copied'])
  named(host, 'Download CSV').click()
  await flush()
  const csv = 'Region,Sales (USD),Returns (USD)\r\nNorth,1200,30\r\nSouth,950,\r\n'
  assert.deepEqual(saved, [{op: 'saveArtifact', name: 'Sales by region.csv', text: csv}])
  assert.equal(named(host, 'Copy').getAttribute('aria-label'), 'Copy the table: Sales by region')

  // The same sources stand under both, each by its number and title.
  const sources = host.querySelectorAll('button').filter(button => button.textContent.startsWith('Source'))
  assert.deepEqual(
    sources.map(button => button.textContent),
    ['Source 1: Sales 2024', 'Source 2: Sales 2025']
  )
  assert.equal(shown(host, 'button').includes(sources[0]), true)
  sources[1].click()
  assert.deepEqual(opened, [SOURCES[1]])
  // A cell that a sheet would run is written as text.
  assert.equal(
    toCsv(
      present({
        rows: [
          ['=SUM(A1)', 1],
          ['a,"b"', -2]
        ]
      })
    ),
    'Region,Sales (USD)\r\n\'=SUM(A1),1\r\n"a,""b""",-2\r\n'
  )
})

test('a plain answer of 10,000 characters gives no presentation, and nothing is drawn. Drawing sends nothing: the client double counts 0 calls', () => {
  const plain = 'A plain sentence of the answer, with 3 numbers and no table. '.repeat(170).slice(0, 10000)
  assert.equal(plain.length, 10000)
  assert.deepEqual(choose(plain, {results: [], sources: SOURCES}), [])
  assert.deepEqual(choose('', {}), [])

  const {host} = page()
  const {shell, calls} = countingShell()
  const opened = []
  const view = draw(host, present(), {shell, sources: SOURCES, preview: source => opened.push(source)})
  named(host, 'Table').click()
  named(host, 'Chart').click()
  view.update(present({omitted: 2}))
  view.dispose()
  assert.deepEqual(calls, [])
  assert.deepEqual(opened, [])
  assert.deepEqual(host.childNodes, [])
})

test('withdrawn and moved-on sources. saveToNote gives one append with sources and revision', async () => {
  const {host} = page()
  const view = draw(host, present(), {sources: SOURCES})
  assert.equal(texts(host, 'td').length, 2)
  view.update(present(), {states: {cite_b: {state: 'changed', newest: 9}}})
  assert.ok(texts(host, 'p').includes('Made from an earlier version: revision 7.'))
  assert.equal(texts(host, 'td').length, 2)
  view.update(present(), {states: {cite_a: {state: 'revoked', newest: null}}})
  assert.ok(texts(host, 'p').includes('A source of this result was withdrawn, so its values are not shown.'))
  assert.deepEqual(host.querySelectorAll('td,svg,table'), [])
  assert.equal(named(host, 'Copy'), undefined)
  assert.equal(host.textContent.includes('1200'), false)

  const asked = []
  const client = result => ({
    ask(sent) {
      asked.push(sent)
      return {key: 'k', result: Promise.resolve(result), again: () => assert.fail('nothing is sent again')}
    }
  })
  const done = {v: 1, state: 'done', problem: null, data: []}
  const turn = {chat: 'chat_1', turn: 'turn_1'}
  const text = [
    '**Sales by region**',
    '',
    '| Region | Sales (USD) |',
    '| --- | ---: |',
    '| North | 1200 |',
    '| South | Unknown |',
    '',
    '3 more rows are left out.',
    '',
    'Sources: 1, 2 of the answer. Revision 7.'
  ].join('\n')
  const value = present({
    rows: [
      ['North', 1200],
      ['South', null]
    ],
    omitted: 3
  })
  const reference = await saveToNote({client: client(done), note: noteReference(), presentation: value, turn})
  assert.deepEqual(asked, [
    {
      action: 'notes.draft.change',
      input: {note: 'note_1', base_revision: 4, changes: [{op: 'append', text}]},
      chat: 'chat_1',
      review: false
    }
  ])
  assert.deepEqual(reference, noteReference({revision: null, label: 'Sales by region'}))

  // Without a note it is a new one, and no RESULT names its ID.
  asked.length = 0
  const untitled = present({title: '', rows: [['a|b\nc', 1]], sources: [], revision: null})
  assert.equal(await saveToNote({client: client(done), note: null, presentation: untitled, turn}), null)
  const content = '| Region | Sales (USD) |\n| --- | ---: |\n| a\\|b c | 1 |'
  assert.deepEqual(asked, [
    {action: 'notes.draft.new', input: {title: 'Saved result', content}, chat: 'chat_1', review: false}
  ])

  // Any other state is an error with the code of the RESULT.
  const blocked = {v: 1, state: 'blocked', problem: 'stale_revision', data: []}
  await assert.rejects(saveToNote({client: client(blocked), note: noteReference(), presentation: value, turn}), {
    code: 'stale_revision'
  })

  // A live session is saved as its reference alone.
  asked.length = 0
  const session = present({component: 'session', title: 'Browser', columns: [], rows: [], sources: [], revision: null})
  const live = noteReference({kind: 'tool', id: 'op_9', revision: null, label: 'Browser'})
  await saveToNote({client: client(done), note: null, presentation: {...session, reference: live}, turn})
  assert.match(asked[0].input.content, /^\*\*Browser\*\*\n\n\[Browser\]\(luma:ref\/1\/[\w-]+\)$/)
})

test('choose: a time table is a line, a text table a bar, every other one a table, and over 200 marks a table', () => {
  const table = (head, rows) =>
    [
      `| ${head.join(' | ')} |`,
      `|${head.map(() => '---').join('|')}|`,
      ...rows.map(row => `| ${row.join(' | ')} |`)
    ].join('\n')
  const one = text => choose(text, {results: [], sources: SOURCES})
  const [line] = one(
    `## Revenue\n\n${table(
      ['Year', 'Revenue (USD)'],
      [
        ['2023', '1,200'],
        ['2024', 'n/a'],
        ['2025', '1,900.5']
      ]
    )}\n`
  )
  assert.deepEqual(line, {
    v: 1,
    component: 'line',
    title: 'Revenue',
    columns: [
      {name: 'Year', type: 'time', unit: null},
      {name: 'Revenue', type: 'number', unit: 'USD'}
    ],
    rows: [
      ['2023', 1200],
      ['2024', null],
      ['2025', 1900.5]
    ],
    sources: [0, 1],
    reference: null,
    revision: null,
    omitted: 0
  })
  const [bar] = one(
    table(
      ['Region', 'Share'],
      [
        ['North', '40 %'],
        ['South', '60%']
      ]
    )
  )
  assert.equal(bar.component, 'bar')
  assert.deepEqual(bar.columns[1], {name: 'Share', type: 'number', unit: '%'})
  assert.deepEqual(bar.rows, [
    ['North', 40],
    ['South', 60]
  ])
  // Numbers without a unit, units that differ and words: a table, and no chart is drawn on them.
  assert.equal(
    one(
      table(
        ['Region', 'Count'],
        [
          ['North', '4'],
          ['South', '6']
        ]
      )
    )[0].component,
    'table'
  )
  const mixed = one(
    table(
      ['Item', 'Weight'],
      [
        ['Box', '4 kg'],
        ['Bag', '6 lb']
      ]
    )
  )[0]
  assert.equal(mixed.component, 'table')
  assert.deepEqual(mixed.rows, [
    ['Box', '4 kg'],
    ['Bag', '6 lb']
  ])
  assert.equal(
    one(
      table(
        ['Plan', 'Support'],
        [
          ['Free', 'Forum'],
          ['Pro', 'Email']
        ]
      )
    )[0].component,
    'table'
  )
  // 201 marks are a table, 200 a chart. A table inside a code fence is code.
  const rows = count => Array.from({length: count}, (_, row) => [`Item ${row}`, `${row} ms`])
  assert.equal(one(table(['Item', 'Time'], rows(200)))[0].component, 'bar')
  assert.equal(one(table(['Item', 'Time'], rows(201)))[0].component, 'table')
  assert.deepEqual(one(`\`\`\`\n${table(['Item', 'Time'], rows(2))}\n\`\`\`\n`), [])
  // Beyond the bound the first 500 rows stand, and the rest is counted.
  const long = one(table(['Item', 'Time'], rows(520)))[0]
  assert.deepEqual([long.component, long.rows.length, long.omitted], ['table', 500, 20])
  // Two tables are two presentations, in their order.
  assert.deepEqual(
    one(`${table(['A', 'B'], [['x', 'y']])}\n\ntext\n\n${table(['Day', 'Load (%)'], [['2025-01-01', '5']])}`).map(
      p => p.component
    ),
    ['table', 'line']
  )
})

test('a closed luma-view fence is drawn in its panel, and a wrong one keeps its text with one line', () => {
  const {host, document} = page()
  const panels = () => {
    const panel = document.createElement('div')
    const code = document.createElement('pre')
    code.textContent = 'the source'
    panel.append(code)
    host.append(panel)
    return panel
  }
  const {view, dispose} = viewer({answer: ANSWER, sources: SOURCES})
  const good = panels()
  view(good, fence(present()))
  assert.deepEqual(good.querySelectorAll('pre'), [])
  assert.equal(good.querySelectorAll('rect').filter(mark => mark.dataset.row).length, 2)
  // The same fence again with a new element is drawn again.
  const again = panels()
  view(again, fence(present()))
  assert.equal(again.querySelectorAll('svg').length, 1)

  const lines = {
    '{"v":1,': 'This view could not be read. Its text is shown.',
    [fence(present({v: 2}))]: 'This view has a version that Luma does not know. Its text is shown.',
    [fence(present({component: 'pie'}))]: 'Luma has no view of this kind. The table is shown.',
    [fence(present({extra: 1}))]: 'This view has a field that Luma does not know. Its text is shown.',
    [fence(present({columns: [present().columns[0], {name: 'Sales', type: 'number', unit: null}]}))]:
      'A unit is missing or wrong, so no chart is drawn. The table is shown.'
  }
  for (const [source, line] of Object.entries(lines)) {
    const panel = panels()
    view(panel, source)
    assert.deepEqual(texts(panel, '.luma-view-refused'), [line])
    assert.deepEqual(panel.querySelectorAll('svg'), [])
    const text = line.endsWith('Its text is shown.')
    assert.deepEqual(texts(panel, 'pre'), text ? ['the source'] : [])
    assert.equal(panel.querySelectorAll('table').length, text ? 0 : 1)
  }
  dispose()
  assert.deepEqual(good.querySelectorAll('svg'), [])
})

test('diagram draws through the shell where a part added it, else the source text. session is the block of its reference and keeps no frame', () => {
  const source = 'A --> B'
  const diagram = present({
    component: 'diagram',
    title: 'Flow',
    columns: [{name: 'Source', type: 'text', unit: null}],
    rows: [[source]],
    sources: []
  })
  const plain = page()
  draw(plain.host, diagram, {shell: countingShell().shell})
  assert.deepEqual(texts(plain.host, 'pre'), [source])

  const drawn = []
  let ended = 0
  const block = (host, item) => {
    drawn.push(item)
    return () => ended++
  }
  const added = page()
  const {shell, calls} = countingShell({diagram: block, session: block})
  const first = draw(added.host, diagram, {shell})
  assert.deepEqual(drawn, [{kind: 'diagram', id: null, value: {source, reference: null, revision: 7}}])
  assert.deepEqual(added.host.querySelectorAll('pre'), [])
  first.dispose()
  assert.equal(ended, 1)

  const reference = noteReference({kind: 'tool', id: 'op_9', revision: null, label: 'Browser'})
  const session = present({
    component: 'session',
    title: 'Browser',
    columns: [],
    rows: [],
    sources: [],
    revision: null,
    reference
  })
  assert.equal(validate(session, {}).ok, true)
  // A session holds a reference and nothing else: no row is a place for a frame.
  assert.deepEqual(
    validate({...session, rows: [['frame']], columns: [{name: 'Frame', type: 'text', unit: null}]}, {}),
    {ok: false, why: 'session'}
  )
  assert.deepEqual(validate({...session, reference: null}, {}), {ok: false, why: 'session'})
  drawn.length = 0
  draw(added.host, session, {shell})
  assert.deepEqual(drawn, [{kind: 'session', id: 'op_9', value: {reference}}])
  assert.deepEqual(calls, [])
  const none = page()
  draw(none.host, session, {shell: countingShell().shell})
  assert.ok(texts(none.host, 'p').includes('A live session. It opens only while you have access to it.'))
  assert.equal(named(none.host, 'Copy'), undefined)
})

// The fixed set of Contract 5.15, SCORE: an answer, what it was made from, and the format that fits it.
const md = (head, rows) =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map(row => `| ${row.join(' | ')} |`)
  ].join('\n')
const proposal = (value, answer = '') => `${answer}\n\n\`\`\`luma-view\n${fence(value)}\n\`\`\`\n`
const FIXTURES = [
  {name: 'a short answer', fits: 'text', answer: 'The meeting is on Tuesday at 10.'},
  {name: 'a one-word answer', fits: 'text', answer: 'Yes.'},
  {
    name: 'an explanation with structure',
    fits: 'text',
    answer: '## Why\n\n- First, the cache is cold.\n- Then it warms.\n\n`npm run check` shows it.'
  },
  {name: 'a list with numbers', fits: 'text', answer: '1. Open the note\n2. Press Save\n3. Wait 5 seconds'},
  {name: 'code in the answer', fits: 'text', answer: 'Use this:\n\n```js\nconst a = 1 | 2\n```\n'},
  {
    name: 'an exact comparison in words',
    fits: 'table',
    answer: md(
      ['Plan', 'Support', 'Seats'],
      [
        ['Free', 'Forum', 'one'],
        ['Team', 'Email', 'ten']
      ]
    )
  },
  {
    name: 'an exact comparison of counts',
    fits: 'table',
    answer: md(
      ['Machine', 'Runs'],
      [
        ['Desk', '12'],
        ['Laptop', '7']
      ]
    )
  },
  {
    name: 'a comparison whose first column is a number',
    fits: 'table',
    answer: md(
      ['Rank', 'Time (s)'],
      [
        ['1', '9.58'],
        ['2', '9.69']
      ]
    )
  },
  {
    name: 'a time series by year',
    fits: 'line',
    answer: md(
      ['Year', 'Revenue (USD)'],
      [
        ['2022', '1,000'],
        ['2023', '1,400'],
        ['2024', '1,900']
      ]
    )
  },
  {
    name: 'a time series by day',
    fits: 'line',
    answer: md(
      ['Day', 'Load'],
      [
        ['2025-03-01', '40 %'],
        ['2025-03-02', '55 %'],
        ['2025-03-03', '61 %']
      ]
    )
  },
  {
    name: 'a time series by quarter with two series',
    fits: 'line',
    answer: md(
      ['Quarter', 'In (EUR)', 'Out (EUR)'],
      [
        ['Q1 2025', '10', '8'],
        ['Q2 2025', '12', '9']
      ]
    )
  },
  {
    name: 'a time series with an unknown value',
    fits: 'line',
    answer: md(
      ['Month', 'Users (k)'],
      [
        ['Jan 2025', '4'],
        ['Feb 2025', 'unknown'],
        ['Mar 2025', '6']
      ]
    )
  },
  {
    name: 'a comparison across categories',
    fits: 'bar',
    answer: md(
      ['Region', 'Sales (USD)'],
      [
        ['North', '1,200'],
        ['South', '950']
      ]
    )
  },
  {
    name: 'a comparison across categories in percent',
    fits: 'bar',
    answer: md(
      ['Browser', 'Share'],
      [
        ['Safari', '31%'],
        ['Chrome', '64%']
      ]
    )
  },
  {
    name: 'a comparison across several sources',
    fits: 'bar',
    answer: md(
      ['Source', 'Price ($)', 'Shipping ($)'],
      [
        ['Shop A', '20', '4'],
        ['Shop B', '18', '6']
      ]
    )
  },
  {
    name: 'wrong units',
    fits: 'table',
    answer: md(
      ['Item', 'Weight'],
      [
        ['Box', '4 kg'],
        ['Bag', '6 lb']
      ]
    )
  },
  {
    name: 'missing units',
    fits: 'table',
    answer: md(
      ['Year', 'Visits'],
      [
        ['2024', '300'],
        ['2025', '420']
      ]
    )
  },
  {
    name: 'data beyond the bound of a chart',
    fits: 'table',
    answer: md(
      ['Item', 'Time'],
      Array.from({length: 210}, (_, row) => [`Item ${row}`, `${row} ms`])
    )
  },
  {name: 'a proposal that holds', fits: 'bar', answer: proposal(present(), ANSWER)},
  {
    name: 'a proposal with an invented value',
    fits: 'table',
    answer: proposal(
      present({
        rows: [
          ['North', 1200],
          ['South', 4000]
        ]
      }),
      ANSWER
    )
  },
  {name: 'a proposal of an unknown component', fits: 'table', answer: proposal(present({component: 'pie'}), ANSWER)},
  {name: 'a proposal of an unknown version', fits: 'text', answer: proposal(present({v: 3}), ANSWER)},
  {
    name: 'a proposal that carries a script',
    fits: 'text',
    answer: proposal(present({script: '<script>alert(1)</script>'}), ANSWER)
  },
  {
    name: 'relationships, proposed as a diagram',
    fits: 'diagram',
    answer: proposal(
      present({
        component: 'diagram',
        title: 'Flow',
        columns: [{name: 'Source', type: 'text', unit: null}],
        rows: [['Build --> Test']],
        sources: []
      }),
      'Build --> Test'
    )
  }
]

// What the page shows for an answer: the tables that the fixed rule found, and each fence as its panel would draw it.
function presented(answer) {
  const evidence = {answer, results: [], sources: SOURCES}
  const fences = [...answer.matchAll(/^```luma-view\n([\s\S]*?)\n```$/gm)].map(
    match => propose(match[1], evidence).value
  )
  return [...choose(answer, evidence), ...fences]
}
// Every cell that is shown stands in the answer outside its fences: as it is written, or as the same number.
function tracesTo(answer, value) {
  const text = answer.replace(/^```luma-view\n[\s\S]*?\n```$/gm, '').replaceAll(',', '')
  return value.rows.flat().every(cell => cell === null || text.includes(String(cell)))
}

test('the two shares are printed with the number of fixtures. No claim beyond them', t => {
  assert.equal(FIXTURES.length, 24)
  let fits = 0
  let traces = 0
  for (const fixture of FIXTURES) {
    const views = presented(fixture.answer)
    // Where a fence was refused to its text, nothing is presented, and the answer stays text.
    const format = views.at(-1)?.component ?? 'text'
    if (format === fixture.fits) fits++
    else t.diagnostic(`${fixture.name}: ${format}, and ${fixture.fits} fits`)
    if (views.filter(Boolean).every(view => tracesTo(fixture.answer, view))) traces++
    else t.diagnostic(`${fixture.name}: a shown value stands nowhere in the answer`)
  }
  const line = `Presentation fixtures: ${FIXTURES.length}. Format fits: ${fits} of ${FIXTURES.length}. Every shown value traces: ${traces} of ${FIXTURES.length}.`
  t.diagnostic(line)
  assert.match(line, /^Presentation fixtures: 24\. Format fits: \d+ of 24\. Every shown value traces: \d+ of 24\.$/)
  // The fixtures are fixed, so the shares are too. A change of either shows here.
  assert.deepEqual([fits, traces], [24, 23])
})
