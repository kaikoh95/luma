// Contract 5.13, part 6: chats behind the product port. The shipped engine, gate, connections and isolation over the
// scripted store, with hub/products-chats.js in the place of the scripted chats. A connection asks through its tools.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registry} from '../../hub/action-registry.js'
import {rows as chatRows} from '../../hub/action-rows-chats.js'
import {createHistory} from '../../hub/chat-history.js'
import {tools as generated} from '../../hub/connector-tools.js'
import {canonical, sha} from '../../hub/engine-identity.js'
import {chatsKind} from '../../hub/products-chats.js'
import {old} from '../support/today-chats.js'
import {createWorld, ids, row} from '../support/world.js'

const uuid = n => 'c4a70000-0000-4000-8000-' + String(n).padStart(12, '0')
const MISSING = uuid(99)
const ref = (kind, id, more = {}) => ({
  kind,
  id,
  account: ids.account,
  machine: ids.coordinator,
  grant: 'none',
  origin: 'none',
  ...more
})
const chat = (id, turns, extra = {}) => row('chat', id, null, {rows: [], turns, files: []}, extra)
const turn = (n, more = {}) =>
  old(uuid(1000 + n), {at: 1000 + n, ask: said('question ' + n), answer: said('answer ' + n), ...more})
const said = text => ({text, cut: false, source: 'coordinator'})
const mark = (id, fields) => {
  const text = canonical({v: 1, title: null, archived: false, deleted: null, gone: null, ...fields})
  const author = {kind: 'luma', id: 'none', label: 'none'}
  return {id: 'chatmark_' + id, author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
}

async function open(t, {lines = [], chats = [], texts = [], notes = []} = {}) {
  const held = new Set()
  const local = {has: id => held.has(id), away: requester => requester.kind === 'web'}
  const history = createHistory({local, machine: ids.coordinator})
  const world = await createWorld({
    lines,
    rows: {chats, texts, notes},
    kinds: clock => [chatsKind({clock, history})]
  })
  t.after(() => world.close())

  // A second connection of the same computer, with ask and status alone.
  const full = world.view.connection('conn_agent')
  const coordinator = ref('coordinator', ids.coordinator)
  const head = {
    epoch: 1,
    workspace: ids.workspace,
    account: ids.account,
    run: null,
    step: null,
    operation: null,
    requester: coordinator
  }
  const record = {
    ...full,
    id: 'conn_asker',
    label: 'asker',
    scopes: full.scopes.filter(({scope}) => ['ask', 'status'].includes(scope))
  }
  await world.parts.journal.transact(() => ({entries: [{...head, type: 'connection', record}], changes: []}), {
    flush: true,
    lane: 'owner'
  })
  const channel = {...world.agent.channel, label: 'asker'}
  const asker = {
    channel,
    get requester() {
      return world.parts.stamp(channel).requester
    }
  }

  const call = (who, tool, input = {}) => world.done(world.tool(who.channel, {tool, input}))
  // One turn that has ended, with a second of the clock behind it. A connection's ask waits for the owner's press.
  async function asks(text, {by = world.owner, ...input} = {}) {
    const asked = await world.ask(text, {by, ...input})
    if (asked.state === 'waiting') await world.answer(asked)
    await world.settle()
    await world.clock.advance(1000)
    return asked.ids.chat
  }
  const listed = answer => answer.data.map(item => item.source.id)
  const texts_ = answer => answer.data.map(item => item.value.text)
  return {world, held, asker, agent: world.agent, call, asks, listed, texts: texts_}
}

test('chats_list and chats_read through the whole gate: a connection with ask sees its own chats, one with owner_chats:read those of the owner too, newest first and by cursor', async t => {
  const imported = uuid(11)
  const {asker, agent, call, asks, listed, texts} = await open(t, {
    lines: ['answer one', 'answer two', 'answer to the asker', 'answer to the agent'].map(text => ({text})),
    chats: [
      chat(
        imported,
        Array.from({length: 13}, (_, n) => turn(n)),
        {title: 'Imported'}
      )
    ]
  })
  const one = await asks('owner question one')
  const two = await asks('owner question two')
  const ofAsker = await asks('asker question', {by: asker})
  const ofAgent = await asks('agent question', {by: agent})

  // ask alone: its own chat and no other.
  const own = await call(asker, 'chats_list')
  assert.deepEqual(listed(own), [ofAsker])
  assert.deepEqual(own.data[0].value, {title: 'asker question'})
  assert.deepEqual(own.steps[0].action, 'chats.list.own')
  assert.deepEqual(texts(await call(asker, 'chats_read', {chat: ofAsker})), ['asker question', 'answer to the asker'])
  assert.equal((await call(asker, 'chats_read', {chat: one})).problem, 'not_found')

  // owner_chats:read: its own and the owner's, newest first, and never that of the other connection.
  const all = await call(agent, 'chats_list')
  assert.deepEqual(listed(all), [ofAgent, two, one, imported, ids.chat])
  assert.equal(all.steps[0].action, 'chats.list.owner')
  assert.deepEqual(
    all.data.map(item => item.value.title),
    ['agent question', 'owner question two', 'owner question one', 'Imported', 'Planning']
  )
  const read = await call(agent, 'chats_read', {chat: one})
  assert.deepEqual(texts(read), ['owner question one', 'answer one'])
  assert.deepEqual(
    read.data.map(item => [item.kind, item.author.kind, item.source.kind, item.source.id]),
    [
      ['chat', 'owner', 'chat', one],
      ['chat', 'provider', 'chat', one]
    ]
  )
  assert.deepEqual(texts(await call(agent, 'chats_read', {chat: ofAgent})), ['agent question', 'answer to the agent'])

  // The list by cursor.
  const first = await call(agent, 'chats_list', {limit: 2})
  assert.deepEqual([listed(first), first.ids.omitted], [[ofAgent, two], 3])
  const second = await call(agent, 'chats_list', {limit: 2, cursor: first.ids.cursor})
  assert.deepEqual([listed(second), second.ids.omitted], [[one, imported], 1])
  const third = await call(agent, 'chats_list', {limit: 2, cursor: second.ids.cursor})
  assert.deepEqual([listed(third), third.ids.cursor], [[ids.chat], null])

  // A chat, 25 asks and answers at a time, oldest first.
  const page = await call(agent, 'chats_read', {chat: imported})
  assert.equal(page.data.length, 25)
  assert.deepEqual(texts(page).slice(0, 3), ['question 0', 'answer 0', 'question 1'])
  assert.deepEqual([page.data[0].at, page.data[0].author.kind, page.data[1].author.kind], [1000, 'owner', 'provider'])
  assert.equal(page.ids.omitted, 1)
  const rest = await call(agent, 'chats_read', {chat: imported, cursor: page.ids.cursor})
  assert.deepEqual([texts(rest), rest.ids.cursor], [['answer 12'], null])
  const few = await call(agent, 'chats_read', {chat: imported, limit: 3})
  assert.deepEqual([few.data.length, few.ids.omitted], [3, 23])
  assert.equal((await call(agent, 'chats_read', {chat: imported, cursor: 'p2.1'})).problem, 'invalid_input')
})

test('never: a chat of a phone, a web workspace, a member, another connection, a local one, a deleted one. Each is byte for byte the not_found of an ID that does not exist', async t => {
  const hidden = {
    phone: chat(uuid(12), [turn(1)], {ownerOfChat: ref('device', 'phone_1')}),
    web: chat(uuid(13), [turn(2)], {ownerOfChat: ref('web', 'web_1')}),
    member: chat(uuid(14), [turn(3)], {author: {kind: 'member', id: 'member_1', label: 'none'}}),
    other: chat(uuid(15), [turn(4)], {
      ownerOfChat: ref('connection', 'conn_other', {grant: 1, origin: {connection: 'conn_other', grant: 1}})
    }),
    local: chat(uuid(16), [turn(5)]),
    deleted: chat(uuid(17), [turn(6)])
  }
  const {world, held, asker, agent, call, asks, listed} = await open(t, {
    lines: [{text: 'an answer that stays on this Mac'}, {text: 'an answer that was deleted'}],
    chats: Object.values(hidden),
    texts: [mark(uuid(17), {deleted: {at: 1, turns: []}})]
  })
  held.add(uuid(16))
  // The same two for a chat that has runs and no row.
  const localRun = await asks('a question that stays on this Mac')
  held.add(localRun)
  const deletedRun = await asks('a question that was deleted')
  await world.parts.journal.transact(
    () => ({
      changes: [{table: 'texts', id: 'chatmark_' + deletedRun, value: mark(deletedRun, {gone: {device: 'd', at: 1}})}]
    }),
    {flush: true, lane: 'owner'}
  )

  const cases = {
    ...Object.fromEntries(Object.entries(hidden).map(([name, value]) => [name, value.id])),
    localRun,
    deletedRun
  }
  for (const who of [agent, asker]) {
    const missing = await call(who, 'chats_read', {chat: MISSING})
    assert.equal(missing.problem, 'not_found')
    for (const [name, id] of Object.entries(cases))
      assert.deepEqual(await call(who, 'chats_read', {chat: id}), missing, name)
  }
  assert.deepEqual(listed(await call(agent, 'chats_list')), [ids.chat])
  assert.deepEqual(listed(await call(asker, 'chats_list')), [])
})

test('no result card, source, step or tool evidence in what a connection reads, and the marker words planted in them are not there', async t => {
  const note = uuid(21),
    imported = uuid(22)
  const look = {name: 'look_up', input: {kind: 'tool', id: 'notes.read'}}
  const planted = turn(7, {
    detail: 'MARKER-detail',
    other: [{source: 'app', side: 'answer', text: 'MARKER-other', cut: false}],
    execution: {provider: 'claude', model: 'MARKER-model'},
    was: {results: [{title: 'MARKER-card'}], sources: [{title: 'MARKER-source'}], steps: ['MARKER-step']}
  })
  const {world, agent, call, asks, texts} = await open(t, {
    lines: [{use: [look]}, {use: [{name: 'notes_read', input: {note}}]}, {text: 'A plain answer.'}],
    notes: [row('note', note, 'MARKER-title', {text: 'MARKER-evidence', diagrams: [], published: null})],
    chats: [chat(imported, [planted])]
  })
  const asked = await asks('Read my note.')
  // The turn did read the note: its step, its evidence and its source stand in the journal.
  const run = world.view.run(world.view.chat(asked).runs[0])
  assert.ok(world.view.steps(run.id).some(step => step.action === 'notes.read'))

  for (const [id, said] of [
    [asked, ['Read my note.', 'A plain answer.']],
    [imported, ['question 7', 'answer 7']]
  ]) {
    const answer = await call(agent, 'chats_read', {chat: id})
    assert.deepEqual(texts(answer), said)
    for (const item of answer.data) {
      assert.deepEqual(Object.keys(item.value), ['text'])
      assert.deepEqual(item.sources, [])
    }
    assert.doesNotMatch(JSON.stringify(answer), /MARKER/)
  }
  assert.doesNotMatch(JSON.stringify(await call(agent, 'chats_list')), /MARKER/)
})

// The four rows by their content without the version. A row that changes takes a new sum here and a new version.
const ROWS = {
  'chats.list.own': [1, 'b91705925a2e'],
  'chats.list.owner': [1, 'ff100a231b5b'],
  'chats.read.own': [1, 'd4f6045def5a'],
  'chats.read.owner': [1, '7251d19d9077']
}

test('the tool list has the bytes of before where no row changed, and a changed row has a new version', () => {
  const everything = {
    actions: new Set(registry.actions.map(action => action.id)),
    scopes: new Set(registry.actions.flatMap(action => [action.scope, action.second]))
  }
  const now = registry.toolsFor(everything, 'local')
  assert.equal(sha(now), sha(generated))
  assert.deepEqual(
    Object.fromEntries(chatRows.map(({version, ...fields}) => [fields.id, [version, sha(fields).slice(7, 19)]])),
    ROWS
  )
  assert.deepEqual(
    now.filter(tool => tool.name.startsWith('chats_')).map(tool => tool.actions),
    [
      ['chats.list.own', 'chats.list.owner'],
      ['chats.read.own', 'chats.read.owner']
    ]
  )
})

test('a chat with a row of a phone and a first run of the app is not_found for a connection', async t => {
  const phone = uuid(31),
    app = uuid(32)
  const {agent, call, asks, listed, texts, world} = await open(t, {
    lines: [{text: 'an answer in the chat of a phone'}, {text: 'an answer in the chat of the app'}],
    chats: [chat(phone, [turn(8)], {ownerOfChat: ref('device', 'phone_1')}), chat(app, [turn(9)])]
  })
  assert.equal(await asks('the app goes on in the chat of a phone', {chat: phone}), phone)
  assert.equal(await asks('the app goes on in its own chat', {chat: app}), app)
  assert.equal(world.view.chat(phone).runs.length, 1)
  assert.deepEqual(await call(agent, 'chats_read', {chat: phone}), await call(agent, 'chats_read', {chat: MISSING}))
  assert.deepEqual(listed(await call(agent, 'chats_list')), [app, ids.chat])
  // The row first, then the runs.
  assert.deepEqual(texts(await call(agent, 'chats_read', {chat: app})), [
    'question 9',
    'answer 9',
    'the app goes on in its own chat',
    'an answer in the chat of the app'
  ])
})

test('a long answer is cut at the page, and the cursor of chats.read reads it to its end', async t => {
  const long = Array.from({length: 9000}, (_, n) => 'w' + n + '\u{1f600}').join(' ')
  const id = uuid(41)
  const {agent, call} = await open(t, {chats: [chat(id, [turn(10, {answer: said(long)}), turn(11)])]})
  const pages = []
  let cursor
  do {
    const answer = await call(agent, 'chats_read', {chat: id, ...(cursor && {cursor})})
    assert.equal(answer.problem, null)
    assert.ok(JSON.stringify(answer.data).length <= 20000)
    pages.push(answer)
    cursor = answer.ids.cursor
  } while (cursor && pages.length < 20)
  assert.equal(cursor, null)
  assert.ok(pages.length > 2)
  const cut = pages.flatMap(page => page.data).filter(item => item.at === 1010 && item.author.kind === 'provider')
  assert.ok(cut.length > 1)
  assert.ok(cut.every(item => item.partial && item.value.text.isWellFormed()))
  assert.equal(cut.map(item => item.value.text).join(''), long)
  assert.equal(cut[0].omitted, long.length - cut[0].value.text.length)
  assert.deepEqual(
    pages
      .at(-1)
      .data.slice(-2)
      .map(item => item.value.text),
    ['question 11', 'answer 11']
  )
})
