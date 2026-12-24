// The ports of this machine put together (Contract 5.19): a launch goes through the link to the executor, to the
// runner and to a program. The program is a made-up child in memory that speaks just enough of its protocol, and
// process.kill is replaced, so that a signal to a process group reaches that child alone.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {rmSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {test} from 'node:test'
import {openJournal} from '../../hub/engine-journal.js'
import {machinePorts} from '../../hub/machine-ports.js'
import {clock as scripted} from '../support/clock.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const start = 1_000_000
const machine = 'm-1'
const folder = '/programs/'

// What each made-up program says. plan is 'report', 'ask' (which ends its turn when it is interrupted) or 'stay'
// (which says that it runs a command and hears no interrupt).
const fakes = {
  codex: {
    help: 'exec --json --approve-for-me',
    script: null,
    asked: 'Run a command\n/work: ls',
    said: {approve: 'accept', decline: 'decline'},
    speak(child, got) {
      const about = {threadId: 'thread_1'}
      const finish = text => {
        child.say({method: 'item/completed', params: {...about, item: {type: 'agentMessage', text}}})
        child.say({method: 'turn/completed', params: {...about, turn: {status: 'completed'}}})
      }
      if (got.method === 'initialize') child.say({id: got.id, result: {}})
      else if (got.method === 'thread/start')
        child.say({id: got.id, result: {thread: {id: 'thread_1', ephemeral: true}}})
      else if (got.method === 'turn/start') {
        child.say({id: got.id, result: {turn: {id: 'turn_1'}}})
        if (child.plan === 'report') finish('It is done.')
        else if (child.plan === 'ask')
          child.say({
            id: 50,
            method: 'item/commandExecution/requestApproval',
            params: {...about, turnId: 'turn_1', command: 'ls', cwd: '/work'}
          })
        else child.say({method: 'item/started', params: {...about, item: {type: 'commandExecution', id: 'item_1'}}})
      } else if (got.id === 50 && got.result) finish(got.result.decision)
      else if (got.method === 'turn/interrupt' && child.plan === 'ask')
        child.say({method: 'turn/completed', params: {...about, turn: {status: 'interrupted'}}})
    }
  },
  claude: {
    help: '--print --input-format --permission-prompts --model',
    script: null,
    asked: 'Run a command\n{"command":"ls"}',
    said: {approve: 'allow', decline: 'deny'},
    speak(child, got) {
      const finish = text =>
        child.say({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: text,
          usage: {input_tokens: 1, output_tokens: 1}
        })
      if (got.type === 'user') {
        child.say({type: 'system', subtype: 'init'})
        if (child.plan === 'report') finish('It is done.')
        else if (child.plan === 'ask')
          child.say({
            type: 'control_request',
            request_id: 'request_1',
            request: {subtype: 'can_use_tool', tool_name: 'Bash', input: {command: 'ls'}}
          })
        else child.say({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash'}]}})
      } else if (got.type === 'control_response') finish(got.response.response.behavior)
      else if (got.type === 'control_request' && got.request.subtype === 'interrupt' && child.plan === 'ask')
        child.say({type: 'result', subtype: 'error_during_execution', is_error: true})
    }
  },
  'gemini-cli': {
    help: '--acp --model --approval-mode',
    script: '/programs/gemini.js',
    asked: 'Run a command\nls',
    said: {approve: 'yes', decline: 'no'},
    speak(child, got) {
      const finish = text => {
        child.say({
          method: 'session/update',
          params: {update: {sessionUpdate: 'agent_message_chunk', content: {text}}}
        })
        child.say({id: child.turn, result: {stopReason: 'end_turn', usage: {inputTokens: 1, outputTokens: 1}}})
      }
      if (got.method === 'initialize') child.say({id: got.id, result: {}})
      else if (got.method === 'session/new') child.say({id: got.id, result: {sessionId: 'session_1'}})
      else if (got.method === 'session/prompt') {
        child.turn = got.id
        if (child.plan === 'report') finish('It is done.')
        else if (child.plan === 'ask')
          child.say({
            id: 60,
            method: 'session/request_permission',
            params: {
              toolCall: {kind: 'execute', title: 'ls'},
              options: [
                {optionId: 'yes', kind: 'allow_once', name: 'Allow'},
                {optionId: 'no', kind: 'reject_once', name: 'Reject'}
              ]
            }
          })
        else child.say({method: 'session/update', params: {update: {sessionUpdate: 'tool_call', kind: 'execute'}}})
      } else if (got.id === 60 && got.result?.outcome.outcome === 'selected') finish(got.result.outcome.optionId)
      else if (got.method === 'session/cancel' && child.plan === 'ask')
        child.say({id: child.turn, result: {stopReason: 'cancelled'}})
    }
  }
}

const route = (provider, model, permissions) => ({
  provider,
  model,
  holds: ['machine-run'],
  revision: 1,
  permissions
})
const routes = [
  route('codex', 'undisclosed', ['default', 'read-only']),
  route('claude', 'model-a', ['default']),
  route('claude', 'model-b', ['default']),
  route('claude', 'undisclosed', ['default', 'acceptEdits']),
  route('gemini-cli', 'undisclosed', ['default', 'auto_edit'])
]

const never = name => () => {
  throw new Error('A test opens no ' + name + '.')
}

// The made-up programs of one test: the clock, each child that was spawned, and each signal to a process group.
function programs(t) {
  const stage = {
    clock: scripted({at: start}),
    made: [],
    signals: [],
    plan: 'report',
    spawn(file, args, options) {
      const child = Object.assign(new EventEmitter(), {
        pid: 4001 + stage.made.length,
        file,
        args,
        options,
        plan: stage.plan,
        gone: false,
        turn: null,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => false,
        say: line => child.stdout.write(JSON.stringify(line) + '\n'),
        leave() {
          if (child.gone) return
          child.gone = true
          child.stdout.end()
          child.stderr.end()
          child.emit('exit', 0, null)
        }
      })
      const fake = fakes[file.slice(folder.length)]
      let rest = ''
      // A program answers after the write that reached it, never inside it.
      child.stdin.on('data', chunk =>
        setImmediate(() => {
          const lines = (rest + chunk).split('\n')
          rest = lines.pop()
          for (const line of lines) fake.speak(child, JSON.parse(line))
        })
      )
      // A program that sees the end of its input goes.
      child.stdin.on('end', child.leave)
      stage.made.push(child)
      return child
    }
  }
  t.mock.method(process, 'kill', (pid, signal) => {
    const child = stage.made.find(one => one.pid === -pid)
    if (!child || child.gone) throw Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'})
    if (signal !== 0) {
      stage.signals.push([pid, signal])
      child.leave()
    }
    return true
  })
  return stage
}

// machinePorts over a stand-in of what providerPorts gives, with its link and its attach, as the host calls them.
async function opened(t, stage, {dir = tempFolder(t), made = false, view = null, helps = {}, consented, spawn} = {}) {
  const listeners = new Set()
  const finds = []
  const base = {
    catalogue: {
      routes: () => routes,
      list: () => [machine],
      machine: () => ({account: 'owner', name: 'This Mac', seenAt: start}),
      consented: (_machine, id) => consented?.(id) ?? true,
      installed: () => ({ok: true, reason: null}),
      on(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    },
    doors: {
      'providers.list': {
        read: true,
        long: false,
        through: null,
        lane: () => null,
        run: async () => ({
          own: machine,
          machines: [{id: machine, providers: Object.keys(fakes).map(provider => ({provider, type: 'cli'}))}]
        })
      }
    },
    attach: async () => ({close: async () => {}})
  }
  const ports = machinePorts({
    base,
    dir,
    find: async id => {
      finds.push(id)
      return {file: folder + id, script: fakes[id].script, help: helps[id] ?? fakes[id].help}
    },
    open: {
      clock: stage.clock,
      spawn: spawn ?? stage.spawn,
      home: '/home/of-the-test',
      browser: never('browser'),
      serve: never('port'),
      connect: never('connection'),
      resolve: never('address'),
      request: never('request'),
      act: never('action'),
      beams: null,
      helper: null
    }
  })
  const link = await ports.link({
    machine,
    dir,
    program: 'program_1',
    secret: async () => Buffer.alloc(32, 7),
    epoch: 1,
    made,
    may: () => ({ok: true})
  })
  const attached = await ports.attach({
    host: {
      machine,
      view,
      epoch: () => 1,
      inside: {account: 'acct-1', workspace: 'ws-1'},
      parts: {journal: {transact: async () => ({ok: false})}}
    },
    made: {hub: {}}
  })
  const send = (op, body) => link.send(machine, {id: 'msg_1', op, body})

  // One launch, and its events as the polls give them.
  async function launch(fields, plan = 'report') {
    stage.plan = plan
    const order = make.launch({
      machine,
      model: 'undisclosed',
      inputs: [],
      deadline: stage.clock.now() + 600_000,
      ...fields
    })
    const run = {
      operation: order.operation,
      reply: await send('launch', {launch: order, capability: null}),
      events: [],
      state: null,
      async until(type) {
        while (!run.events.some(event => event.type === type)) {
          const reply = await send('poll', {operation: run.operation, after: run.events.length, wait: 25_000})
          run.events.push(...reply.events)
          run.state = reply.state
        }
        return run.events.find(event => event.type === type)
      },
      lookup: () => send('lookup', {operation: run.operation})
    }
    return run
  }

  return {
    ports,
    finds,
    send,
    launch,
    change: () => listeners.forEach(heard => heard()),
    async close() {
      await link.close()
      await attached.close()
    }
  }
}

const answer = (run, decision) => ({
  operation: run.operation,
  prompt: 'prompt_1',
  decision,
  choice: null,
  expired: false
})

async function fiveRuns(t, provider) {
  const stage = programs(t)
  const {clock} = stage
  const it = await opened(t, stage)
  const fake = fakes[provider]

  // It runs and reports.
  let run = await it.launch({operation: 'launch_report', provider})
  assert.deepEqual(run.reply, {ok: true, state: 'started'})
  let report = await run.until('report')
  assert.deepEqual([report.text, report.outcome, run.state], ['It is done.', 'reported', 'ended'])
  let looked = await run.lookup()
  assert.deepEqual([looked.found, looked.value.text, looked.value.outcome], ['report', 'It is done.', 'reported'])
  await clock.advance(0)
  assert.equal(stage.made[0].gone, true)

  // It asks and is approved.
  run = await it.launch({operation: 'launch_approved', provider}, 'ask')
  let prompt = await run.until('prompt')
  assert.deepEqual([prompt.prompt, prompt.text, prompt.choices], ['prompt_1', fake.asked, []])
  assert.deepEqual(await it.send('answer', answer(run, 'approve')), {ok: true, repeated: false})
  report = await run.until('report')
  assert.deepEqual([report.text, report.outcome], [fake.said.approve, 'reported'])
  await clock.advance(0)
  assert.equal(stage.made[1].gone, true)

  // It asks and is declined.
  run = await it.launch({operation: 'launch_declined', provider}, 'ask')
  await run.until('prompt')
  assert.deepEqual(await it.send('answer', answer(run, 'decline')), {ok: true, repeated: false})
  report = await run.until('report')
  assert.deepEqual([report.text, report.outcome], [fake.said.decline, 'reported'])
  looked = await run.lookup()
  assert.equal(looked.value.text, fake.said.decline)
  await clock.advance(0)
  assert.equal(stage.made[2].gone, true)

  // Nobody answers for an hour: a launch has no time limit, so the program and its question wait for the person.
  run = await it.launch({operation: 'launch_waiting', provider}, 'ask')
  prompt = await run.until('prompt')
  // The end of the year 9999.
  assert.equal(prompt.expires, 253402214400000)
  await clock.advance(3_600_000)
  assert.equal(stage.made[3].gone, false)
  assert.equal(run.events.filter(event => event.type === 'stopped' || event.type === 'report').length, 0)
  assert.equal((await run.lookup()).found, 'running')
  assert.deepEqual(await it.send('answer', answer(run, 'approve')), {ok: true, repeated: false})
  report = await run.until('report')
  assert.deepEqual([report.text, report.outcome], [fake.said.approve, 'reported'])
  await clock.advance(0)
  assert.equal(stage.made[3].gone, true)
  assert.deepEqual(stage.signals, [])

  // It is stopped, hears nothing, and is ended by the ID of its process group.
  run = await it.launch({operation: 'launch_stopped', provider}, 'stay')
  await run.until('progress')
  assert.equal((await run.lookup()).found, 'running')
  assert.deepEqual(await it.send('stop', {operation: run.operation}), {ok: true, state: 'stopping'})
  assert.equal(stage.made[4].gone, false)
  await clock.advance(2000)
  await run.until('stopped')
  assert.equal(run.state, 'ended')
  assert.equal((await run.lookup()).value.outcome, 'stopped')
  assert.deepEqual(stage.signals, [[-stage.made[4].pid, 'SIGTERM']])
  assert.equal(stage.made[4].gone, true)

  assert.equal(stage.made.length, 5)
  await it.close()
}

test('each fake program: runs and reports, asks and is approved, is declined, waits without a time limit, and is stopped. The process is gone, by ID', async t => {
  await fiveRuns(t, 'codex')
  await fiveRuns(t, 'claude')
  await fiveRuns(t, 'gemini-cli')
})

test('a launch with the second listed model starts once, with that model in its arguments. Default starts with none', async t => {
  const stage = programs(t)
  const it = await opened(t, stage)

  const second = await it.launch({operation: 'launch_second', provider: 'claude', model: 'model-b'})
  await second.until('report')
  const again = await it.launch({operation: 'launch_second', provider: 'claude', model: 'model-b'})
  assert.deepEqual(again.reply, {ok: true, state: 'known'})
  await stage.clock.advance(0)
  assert.equal(stage.made.length, 1)
  const {args} = stage.made[0]
  assert.equal(args[args.indexOf('--model') + 1], 'model-b')
  assert.equal(args.filter(arg => arg === '--model').length, 1)

  const plain = await it.launch({operation: 'launch_default', provider: 'claude'})
  await plain.until('report')
  assert.equal(stage.made.length, 2)
  assert.equal(stage.made[1].args.includes('--model'), false)
  assert.equal(stage.made[1].args.includes('--permission-mode'), false)

  await it.close()
})

test('a version that cannot ask: providers.list says so before any start, and a mode of asking is refused with unsupported, with no process', async t => {
  const stage = programs(t)
  const it = await opened(t, stage, {helps: {codex: 'exec --json'}})
  await stage.clock.advance(0)

  const listed = await it.ports.doors['providers.list'].run({})
  const row = listed.machines[0].providers.find(one => one.provider === 'codex')
  assert.equal(row.asks, false)
  assert.equal(stage.made.length, 0)

  const run = await it.launch({operation: 'launch_asking', provider: 'codex', mode: 'read-only'})
  assert.deepEqual(run.reply, {ok: false, code: 'unsupported'})
  await stage.clock.advance(0)
  assert.equal((await run.lookup()).found, 'none')
  assert.equal(stage.made.length, 0)

  await it.close()
})

test('machine.db is deleted by its exact path between two starts: the earlier run is unknown and no second program starts', async t => {
  const stage = programs(t)
  const {clock} = stage
  const dir = tempFolder(t)
  const journal = openJournal({store: createStore({clock}), clock, moves: {}, versions: [1]})
  t.after(() => journal.close())
  await journal.transact(() => ({
    entries: [make.launchIntended({operation: 'op_run', launch: make.launch({operation: 'launch_old'})})]
  }))
  await clock.advance(1000)

  const first = await opened(t, stage, {dir, view: journal.view})
  const run = await first.launch({operation: 'launch_old', provider: 'claude'}, 'stay')
  await run.until('progress')
  assert.equal((await run.lookup()).found, 'running')
  const closing = first.close()
  await clock.advance(2000)
  await closing
  assert.equal(stage.made[0].gone, true)

  rmSync(join(dir, 'engine', 'machine.db'))
  await clock.advance(1000)
  const second = await opened(t, stage, {dir, view: journal.view, made: true})
  const looked = await second.send('lookup', {operation: 'launch_old'})
  assert.equal(looked.found, 'reserved')
  await clock.advance(0)
  assert.equal(stage.made.length, 1)

  await second.close()
})

test('learn runs in attach and at a change of the catalogue, and starts nothing but the probe', async t => {
  const stage = programs(t)
  const it = await opened(t, stage, {consented: id => id !== 'gemini-cli'})
  await stage.clock.advance(0)
  assert.deepEqual(it.finds, ['codex', 'claude'])

  it.change()
  await stage.clock.advance(0)
  assert.deepEqual(it.finds, ['codex', 'claude', 'codex', 'claude'])
  assert.equal(stage.made.length, 0)

  await it.close()
})

test('a spawn that gives a child with no process ID and no streams: one failed report, and close resolves', async t => {
  const stage = programs(t)
  let spawned = 0
  const spawn = () => {
    spawned++
    return Object.assign(new EventEmitter(), {pid: undefined, stdin: null, stdout: null, stderr: null})
  }
  const it = await opened(t, stage, {spawn})

  const run = await it.launch({operation: 'launch_no_child', provider: 'claude'})
  assert.deepEqual(run.reply, {ok: true, state: 'started'})
  const report = await run.until('report')
  assert.equal(report.outcome, 'failed')
  assert.equal(run.state, 'ended')
  assert.equal(run.events.filter(event => event.type === 'report').length, 1)
  assert.equal((await run.lookup()).value.outcome, 'failed')
  assert.equal(spawned, 1)
  assert.deepEqual(stage.signals, [])

  await it.close()
})
