// Contract 5.23, THE LEARNER: at most one lesson from a chat that rests. A journal over the simulated store, the real
// keeper, the scripted clock, a model call that the test answers and a made-up source. Every value is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {universesAttach} from '../../hub/universe-doors.js'
import {createLearner} from '../../hub/universe-learning.js'
import {newUniverse} from '../../web/universe-client.js'
import {clock as scripted} from '../support/clock.js'
import {head, reserved, runOpened, stateEntry, stepOpened, textRow} from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {sha} from '../../hub/engine-identity.js'
import {eventOf} from '../../hub/universe-lesson.js'

const T0 = 1_800_000_000_000
const account = 'account-ada',
  workspace = 'workspace-1',
  machine = '99999999-9999-4999-8999-999999999999'
const home = '00000000-0000-4000-8000-000000000001'
const localScope = 'luma-local:' + home
const linkedScope = 'https://lumatest.example/auth/v1/made-up'
const owner = {kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none'}
const graphOf = (name, more = {}) => ({...newUniverse(), name, ...more})
const lesson = more => ({
  title: 'Answer length',
  text: 'Keep answers short.',
  theme: null,
  tags: [],
  kind: 'preference',
  replaces: null,
  ...more
})

// A SOURCE over one document in memory, written under the version that was read.
function source(scope, graph) {
  const s = {state: graph ? 'open' : 'none', version: graph ? 1 : null, graph, reads: 0, writes: 0}
  s.port = {
    state: () => s.state,
    until: () => null,
    version: async () => (s.state === 'open' ? s.version : null),
    async read() {
      if (s.state !== 'open') throw Object.assign(Error('universe_locked'), {status: 503})
      s.reads++
      return {scope, version: s.version, graph: structuredClone(s.graph)}
    },
    words: async () => '',
    async write({expected, graph}) {
      await s.before?.()
      if (expected !== s.version) throw Object.assign(Error('stale'), {status: 409})
      s.version++
      s.graph = structuredClone(graph)
      s.writes++
      await s.after?.()
      return {version: s.version}
    }
  }
  // A person's edit: the document moves on, and today's route tells the keeper.
  s.edit = change => {
    change(s.graph)
    s.version++
    s.changed?.()
  }
  return s
}

// One host: a store, its journal, the keeper and the learner. answers: the lesson that each call of the model gives.
async function open(t, {answers = [], graph = graphOf('Home'), linked = null} = {}) {
  const time = scripted({at: T0})
  const store = createStore({clock: time})
  const local = source(localScope, graph)
  const other = source(linkedScope, linked)
  const sources = {local: local.port, linked: other.port}
  const w = {time, local, other, calls: []}
  const start = async () => {
    const journal = openJournal({store, clock: time, moves, versions: [1]})
    w.journal = journal
    w.view = journal.view
    w.host = {
      parts: {journal},
      view: journal.view,
      machine,
      epoch: () => 1,
      inside: {account, workspace}
    }
    w.attached = await universesAttach({
      host: w.host,
      made: {dir: null, hub: {device: () => ({name: 'Made-up Mac'})}},
      channelOf: () => ({account: {id: account}, workspace}),
      clock: time,
      sources
    })
    await w.attached.keeper.settled()
    w.learner = createLearner({
      host: w.host,
      sources,
      clock: time,
      ask: async call => {
        w.calls.push(call)
        if (call.input.system.startsWith('A person asked'))
          return {ok: true, value: JSON.stringify({name: 'Report', steps: [{title: 'Read', instructions: 'Read it.'}]})}
        const next = answers.shift()
        if (next === 'limited') return {ok: false, code: 'limited'}
        const material = JSON.parse(call.input.user)
        const evidence = material.messages.at(-1).id
        return {ok: true, value: JSON.stringify({lesson: next ? {evidence, ...next} : null})}
      }
    })
    await w.settle()
  }
  const close = async () => {
    w.learner.close()
    w.attached.close()
    await w.journal.close()
  }
  w.settle = async () => {
    await w.learner.sweep()
    await w.attached.keeper.settled()
  }
  // Time passes and the chats have rested.
  w.rest = async () => {
    await time.advance(11 * 60_000)
    await w.settle()
  }
  w.restart = async () => {
    await close()
    await start()
  }
  w.lessons = () => local.graph.entries.filter(entry => entry.learning?.event)
  await start()
  t.after(close)
  return w
}

// A turn of the chat that was answered by a program, so no call of Luma's stands in it.
async function turn(w, chat, n, text, {requester = owner, learn = true, local_only, universe} = {}) {
  const at = {machine, provider: 'claude'}
  const x = {run: 'run_' + n, operation: 'op_' + n, requester, account, workspace}
  await w.journal.transact(
    () => ({
      entries: [
        {...runOpened({...x, chat, turn: 'turn_' + n, kind: 'turn', parent: null}), ...(universe && {universe})},
        reserved({
          ...x,
          action: 'luma.ask',
          target: {kind: 'chat', id: chat, revision: null},
          input: 'text_' + n,
          origin: 'client'
        }),
        stepOpened({...x, action: 'luma.ask', title: 'Ask', machine}, 0),
        ...(learn ? [] : [head({type: 'event', name: 'learn', value: false}, x)]),
        stepOpened({...x, action: 'tasks.run', title: 'Task', ...at}, 1),
        stateEntry(1, 'running', 'done', x),
        stateEntry(0, 'running', 'done', x),
        stateEntry('run', 'running', 'done', x)
      ],
      changes: [textRow('text_' + n, JSON.stringify({text, ...(local_only && {local_only})}))]
    }),
    {flush: true, lane: 'owner'}
  )
}

test('a correction after an answer teaches once, after the chat rested, from the person’s words alone', async t => {
  const w = await open(t, {answers: [lesson()]})
  await turn(w, 'chat_a', 1, 'Summarise the plan')
  await turn(w, 'chat_a', 2, 'No, shorter. Always keep it short.')
  await w.settle()
  assert.equal(w.calls.length, 0)
  await w.rest()
  assert.equal(w.calls.length, 1)
  assert.deepEqual(
    JSON.parse(w.calls[0].input.user).messages.map(one => one.text),
    ['Summarise the plan', 'No, shorter. Always keep it short.']
  )
  const [entry] = w.lessons()
  assert.deepEqual(
    [entry.use, entry.source, entry.learning.kind, entry.learning.turn],
    ['reference', 'chats/chat_a', 'preference', 'run_2']
  )
  await w.restart()
  await w.rest()
  assert.equal(w.calls.length, 1)
  assert.equal(w.lessons().length, 1)
})

test('one message alone, outside text, local only, a connection and a Universe switched off teach nothing', async t => {
  const w = await open(t, {answers: [lesson(), lesson(), lesson(), lesson()]})
  await turn(w, 'chat_one', 1, 'Summarise the plan')
  await turn(w, 'chat_web', 2, 'Read the page', {learn: false})
  await turn(w, 'chat_web', 3, 'No, shorter', {learn: false})
  await turn(w, 'chat_local', 4, 'Summarise', {local_only: true})
  await turn(w, 'chat_local', 5, 'No, shorter', {local_only: true})
  const agent = {...owner, kind: 'connection', id: 'conn_1', origin: {connection: 'conn_1', grant: 1}}
  await turn(w, 'chat_agent', 6, 'Summarise', {requester: agent})
  await turn(w, 'chat_agent', 7, 'No, shorter', {requester: agent})
  await w.rest()
  assert.equal(w.calls.length, 0)

  const off = await open(t, {
    answers: [lesson()],
    graph: graphOf('Home', {settings: {learning: false, provider: '', model: '', effort: ''}})
  })
  await turn(off, 'chat_a', 1, 'Summarise the plan')
  await turn(off, 'chat_a', 2, 'No, shorter')
  await off.rest()
  assert.equal(off.calls.length, 0)
})

test('what is asked again and again is proposed as a draft, never a workflow, and not again after a no', async t => {
  const w = await open(t)
  const text = 'Summarise the harbour mooring report'
  for (let n = 1; n <= 3; n++) {
    await turn(w, 'chat_' + n, n, text)
    if (n === 2) await w.rest()
    await w.time.advance(n === 2 ? 86_400_000 : 0)
  }
  await w.rest()
  const [draft] = w.view.rows('drafts')
  assert.equal(draft.author.kind, 'luma')
  assert.equal(draft.body.steps.length, 1)
  assert.deepEqual(w.view.rows('automations'), [])
  assert.deepEqual(await w.learner.decline({draft: draft.id}), {ok: true})
  await w.time.advance(2 * 86_400_000)
  await turn(w, 'chat_4', 4, text)
  await w.rest()
  assert.deepEqual(w.view.rows('drafts'), [])
})

const workId = '11111111-2222-4333-8444-555555555555'
const two = () => graphOf('Home', {universes: [{...graphOf('Work'), id: workId}]})

test('a lesson from a chat in Work lands in Work', async t => {
  const w = await open(t, {answers: [lesson()], graph: two()})
  await turn(w, 'chat_w', 1, 'Summarise the plan', {universe: workId})
  await turn(w, 'chat_w', 2, 'No, shorter', {universe: workId})
  await w.rest()
  assert.equal(w.calls.length, 1)
  assert.equal(w.lessons().length, 0)
  assert.equal(w.local.graph.universes[0].entries.length, 1)
  assert.equal(w.learner.list()[0].universe, workId)
})

test('asked twice in Work and once in Home proposes nothing, a third time in Work proposes there', async t => {
  const w = await open(t, {graph: two()})
  const text = 'Write the weekly sales report'
  await turn(w, 'chat_1', 1, text, {universe: workId})
  await turn(w, 'chat_2', 2, text, {universe: workId})
  await w.rest()
  await w.time.advance(86_400_000)
  await turn(w, 'chat_3', 3, text)
  await w.rest()
  assert.deepEqual(w.view.rows('drafts'), [])
  await turn(w, 'chat_4', 4, text, {universe: workId})
  await w.rest()
  const [draft] = w.view.rows('drafts')
  assert.equal(draft.universe, workId)
  assert.equal(JSON.parse(w.calls.at(-1).input.user).requests.length, 3)
})

test('a lesson that waited for a Universe to be chosen goes to the first one', async t => {
  const w = await open(t, {answers: [lesson()], graph: two()})
  await turn(w, 'chat_a', 1, 'Summarise the plan')
  await turn(w, 'chat_a', 2, 'No, shorter')
  const event = eventOf({digest: sha, workspace, run: 'run_2'})
  const value = {event, run: 'run_2', at: T0, origin: null, universe: null, entry: null, code: null, until: T0 + 1}
  await w.journal.transact(
    () => ({
      entries: [head({type: 'setting', name: 'lesson.' + event, value: {...value, state: 'pending'}}, {run: null})],
      changes: []
    }),
    {flush: true, lane: 'background'}
  )
  await w.restart()
  await w.rest()
  assert.equal(w.lessons().length, 1)
  assert.equal(w.local.graph.universes[0].entries.length, 0)
})

test('an undo finds the entry also after it was moved to another Universe', async t => {
  const w = await open(t, {answers: [lesson()], graph: two()})
  await turn(w, 'chat_w', 1, 'Summarise the plan', {universe: workId})
  await turn(w, 'chat_w', 2, 'No, shorter', {universe: workId})
  await w.rest()
  w.local.edit(graph => graph.entries.push(...graph.universes[0].entries.splice(0)))
  assert.deepEqual(await w.learner.undo({event: w.learner.list()[0].event}), {ok: true})
  assert.deepEqual(w.lessons(), [])
})

test('a lesson whose model was limited stays open and is asked again later', async t => {
  const w = await open(t, {answers: ['limited', lesson()]})
  await turn(w, 'chat_a', 1, 'Summarise the plan')
  await turn(w, 'chat_a', 2, 'No, shorter')
  await w.rest()
  assert.equal(w.learner.list()[0].state, 'pending')
  await w.rest()
  assert.equal(w.calls.length, 1)
  await w.time.advance(3_600_000)
  await w.settle()
  assert.equal(w.lessons().length, 1)
})

test('with only a linked Universe open, a lesson of a chat that names none goes there', async t => {
  const w = await open(t, {answers: [lesson()], graph: null, linked: graphOf('Cloud')})
  await turn(w, 'chat_a', 1, 'Summarise the plan')
  await turn(w, 'chat_a', 2, 'No, shorter')
  await w.rest()
  assert.equal(w.other.graph.entries.length, 1)
})
