// The link of this machine, its executor over a real store in a folder of the test's own, and the table of work
// (Contract 5.19). The performers and the programs are doubles.
import assert from 'node:assert/strict'
import {existsSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {limits} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {machineExecutor, machineLink, works} from '../../hub/machine-link.js'
import {clock as scripted} from '../support/clock.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const start = 1_000_000
const machine = 'm-1'

const done = () => ({outcome: 'done', proof: 'read_back', revision: 2, evidence: null, data: []})

const provider = {
  consented: () => true,
  installed: () => ({ok: true, reason: null}),
  revision: () => 1,
  modes: () => ['default'],
  start: () => ({stop() {}, answer() {}})
}

const command = x => ({
  v: 1,
  operation: 'op_1',
  run: 'run_1',
  step: 0,
  action: 'browser.act',
  version: 1,
  target: {kind: 'machine', id: machine, revision: null},
  digest: 'd1',
  input: {line: 'synthetic'},
  requester: {kind: 'coordinator', id: 'm-0'},
  actor: {kind: 'coordinator', id: 'm-0'},
  workspace: 'ws-1',
  base: null,
  policy: make.admission(),
  epoch: 1,
  deadline: start + 600_000,
  receiptId: 'rcpt_1',
  attempt: 1,
  needsApprover: false,
  approver: null,
  ...x
})

const message = (op, body) => ({id: 'msg_1', op, body})
const found = async (executor, operation) => (await executor.receive(message('lookup', {operation}))).found

// A home and its machine. open() again is a new start over the same folder.
function home(t) {
  const dir = tempFolder(t)
  const clock = scripted({at: start})
  const it = {
    dir,
    clock,
    file: join(dir, 'engine', 'machine.db'),
    performed: 0,
    /** @type {any} */
    view: null,
    async open({made = false, parts, carries = undefined} = {}) {
      const work = works({
        parts: parts ?? [
          {
            actions: ['browser.act'],
            ready: () => null,
            perform: async () => {
              it.performed++
              return done()
            }
          }
        ]
      })
      const executor = await machineExecutor({
        dir,
        machine,
        secret: async () => Buffer.alloc(32, 7),
        program: 'program_1',
        made,
        view: () => it.view,
        clock,
        limits,
        provider,
        work,
        carries,
        epoch: () => 1,
        may: () => ({ok: true})
      })
      t.after(() => executor.close())
      return executor
    }
  }
  return it
}

test('a message goes in and its reply comes out as copies. Another machine without other: no_reply. A signal ends the wait, and the work goes on', async () => {
  const seen = []
  const answer = {ok: true, data: ['kept']}
  let release
  let ended = false
  const link = machineLink({
    machine,
    receive: async given => {
      seen.push(given)
      if (given.op === 'do') {
        await new Promise(resolve => {
          release = resolve
        })
        ended = true
      }
      return answer
    }
  })

  const sent = message('lookup', {operation: 'op_1'})
  const reply = await link.send(machine, sent)
  assert.deepEqual(seen[0], sent)
  assert.notEqual(seen[0].body, sent.body)
  reply.data.push('changed')
  assert.deepEqual(answer.data, ['kept'])

  await assert.rejects(link.send('m-2', sent), {message: 'no_reply'})
  assert.equal(seen.length, 1)

  const stop = new AbortController()
  const waiting = link.send(machine, message('do', {}), stop.signal)
  stop.abort()
  await assert.rejects(waiting, {message: 'no_reply'})
  assert.equal(ended, false)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ended, true)
})

test('another machine goes to other, and a machine that cannot answer is no_reply', async () => {
  const passed = []
  const link = machineLink({
    machine,
    receive: async () => {
      throw new Error('store_closed')
    },
    other: {
      send: async (to, given) => {
        passed.push([to, given.op])
        return {ok: true}
      }
    }
  })
  assert.deepEqual(await link.send('m-2', message('poll', {})), {ok: true})
  assert.deepEqual(passed, [['m-2', 'poll']])
  await assert.rejects(link.send(machine, message('poll', {})), {message: 'no_reply'})
})

test('the table: two parts with one action is kind_taken, an action that none names is unsupported and reserves nothing, and a part that is not there yet is asked again at the next command', async t => {
  const part = actions => ({actions, ready: () => null, perform: async () => done()})
  assert.throws(() => works({parts: [part(['beam.act']), part(['beam.read', 'beam.act'])]}), {message: 'kind_taken'})

  let there = false
  const executor = await home(t).open({
    parts: [{actions: ['beam.act'], ready: () => (there ? null : 'unsupported'), perform: async () => done()}]
  })

  const unnamed = command({action: 'screens.control'})
  assert.deepEqual(await executor.receive(message('do', unnamed)), {ok: false, code: 'unsupported'})
  assert.equal(await found(executor, 'op_1'), 'none')

  const early = command({operation: 'op_2', action: 'beam.act'})
  assert.deepEqual(await executor.receive(message('do', early)), {ok: false, code: 'unsupported'})
  there = true
  const reply = await executor.receive(message('do', early))
  assert.equal(reply.receipt.outcome, 'done')
})

test('the store: a command that was carried out keeps its receipt over a close and a new start, and close leaves no open file', async t => {
  const it = home(t)
  const first = await it.open()
  const reply = await first.receive(message('do', command()))
  assert.equal(reply.receipt.outcome, 'done')
  await first.close()
  assert.equal(existsSync(it.file + '-open'), false)
  assert.equal(existsSync(it.file + '-wal'), false)

  const second = await it.open({made: true})
  const looked = await second.receive(message('lookup', {operation: 'op_1'}))
  assert.equal(looked.found, 'receipt')
  assert.deepEqual(looked.value, reply.receipt)
  assert.equal(it.performed, 1)
})

test('machine.db is deleted by its exact path between two starts of an engine that had work: a lookup of an earlier operation says reserved, before the view is there and after it. One whose intent is newer than the file says none. In a home that never had work every lookup is that of the executor', async t => {
  const it = home(t)
  const journal = openJournal({store: createStore({clock: it.clock}), clock: it.clock, moves: {}, versions: [1]})
  t.after(() => journal.close())
  const intend = (operation, launch) =>
    journal.transact(() => ({
      entries: [
        make.intended({operation}),
        make.launchIntended({operation: operation + '_run', launch: make.launch({operation: launch})})
      ]
    }))

  const first = await it.open()
  await intend('op_old', 'launch_old')
  // A home that never had work: the file is new, and nothing changes.
  assert.equal(await found(first, 'op_old'), 'none')
  it.view = journal.view
  assert.equal(await found(first, 'op_old'), 'none')
  await first.receive(message('do', command()))
  await first.close()

  rmSync(it.file)
  await it.clock.advance(1000)
  it.view = null
  const second = await it.open({made: true})
  for (const operation of ['op_1', 'op_old', 'launch_old']) assert.equal(await found(second, operation), 'reserved')

  it.view = journal.view
  await it.clock.advance(1000)
  await intend('op_new', 'launch_new')
  assert.equal(await found(second, 'op_old'), 'reserved')
  assert.equal(await found(second, 'launch_old'), 'reserved')
  assert.equal(await found(second, 'op_new'), 'none')
  assert.equal(await found(second, 'launch_new'), 'none')

  // What the file knows of its own stands at the next start, and so does the row of its making.
  await second.close()
  it.view = null
  const third = await it.open()
  assert.equal(await found(third, 'op_old'), 'reserved')
})

test('a carried device gets device actions alone: no other command and no launch. A linked machine gets its own message', async t => {
  const carries = id => id === 'phone-1'
  const it = home(t)
  const run = {actions: ['devices.run.timer', 'browser.act'], ready: () => null, perform: async () => done()}
  const executor = await it.open({parts: [run], carries})
  const passed = []
  const link = machineLink({
    machine,
    receive: executor.receive,
    carries,
    other: {
      send: async to => {
        passed.push(to)
        return {ok: true}
      }
    }
  })
  const target = {kind: 'machine', id: 'phone-1', revision: null}
  const timer = command({action: 'devices.run.timer', target})
  assert.equal((await link.send('phone-1', message('do', timer))).ok, true)
  const other = command({operation: 'op_2', target})
  assert.equal((await link.send('phone-1', message('do', other))).code, 'not_found')
  const launch = make.launch({operation: 'launch_1', machine: 'phone-1'})
  assert.equal((await link.send('phone-1', message('launch', {launch}))).code, 'not_found')
  await link.send('m-2', message('do', command({operation: 'op_3'})))
  assert.deepEqual(passed, ['m-2'])
})
