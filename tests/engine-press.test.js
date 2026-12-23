import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {createPresence, createPressDoor} from '../hub/engine-press.js'
import {answered, createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {agent} from './simulator/surfaces.js'
import * as webModule from './simulator/web.js'

const HANDOFF = 'hand_' + 'a'.repeat(32), OTHER = 'hand_' + 'b'.repeat(32)
const DIGEST = 'sha256:' + '1'.repeat(64), OTHER_DIGEST = 'sha256:' + '2'.repeat(64)
const FILE = 'sha256:' + '3'.repeat(64)

const appChannel = {via: 'app', account: {id: 'account', standing: 'owner'}, constellation: 'c', workspace: 'w',
  machine: 'm', deviceClass: 'desktop', shares: 0, label: null, handle: null, capability: null, peer: null,
  insideRun: false, proof: null}
const proven = {...appChannel, proof: 'os-prompt'}
const asked = {handoff: HANDOFF, digest: DIGEST, decision: 'approve'}
const yes = {ok: true, proofClass: 'os-prompt'}, no = {ok: false, proofClass: 'none'}

const line = (extra = {}) => ({type: 'press', handoff: HANDOFF, digest: DIGEST, decision: 'approve', shown: [], ...extra})
const text = value => JSON.stringify(value) + '\n'
const tick = () => new Promise(resolve => setImmediate(resolve))

// A door over a stand-in of the contract. answer is what the stand-in does with a press.
function stood({answer = async () => ({}), item = null, stamp = () => ({ok: true, requester: {id: 'owner'}})} = {}) {
  const input = new PassThrough(), pressed = [], inspected = []
  const presence = createPresence()
  const contract = {
    async inspect(call) {
      inspected.push(call)
      return {data: item ? [{kind: 'card', value: item}] : []}
    },
    async answer(call) {
      pressed.push({...call, proof: presence.check(call.channel, {handoff: call.input.handoff, digest: call.input.digest,
        decision: call.input.decision})})
      return answer(call)
    }
  }
  const door = createPressDoor({contract, stamp, channel: appChannel, presence, input})
  const write = async chunk => { input.write(chunk); await tick() }
  return {input, door, presence, pressed, inspected, write}
}

test('check without its second argument, or with a part of it missing, is a no', () => {
  const presence = createPresence()
  presence.hold(asked)
  assert.deepEqual(presence.check(proven), no)
  assert.deepEqual(presence.check(proven, null), no)
  for (const part of ['handoff', 'digest', 'decision']) {
    const {[part]: left, ...rest} = asked
    assert.deepEqual(presence.check(proven, rest), no, part)
  }
  presence.hold({handoff: HANDOFF, digest: DIGEST})
  assert.deepEqual(presence.check(proven, {handoff: HANDOFF, digest: DIGEST}), no)
  assert.deepEqual(presence.check(proven, asked), yes)
})

test('a hold answers once, for its own handoff, digest and decision', () => {
  const presence = createPresence()
  const release = presence.hold(asked)
  for (const other of [{handoff: OTHER}, {digest: OTHER_DIGEST}, {decision: 'decline'}])
    assert.deepEqual(presence.check(proven, {...asked, ...other}), no)
  for (const channel of [appChannel, {...proven, via: 'portal', proof: 'passport-session'}, {...proven, via: 'portal'},
    {...proven, proof: 'passport-session'}])
    assert.deepEqual(presence.check(channel, asked), no)
  assert.deepEqual(presence.check(proven, asked), yes)
  assert.deepEqual(presence.check(proven, asked), no)
  // A release takes its own entry and no other, and one of a used hold does nothing.
  const first = presence.hold(asked)
  presence.hold(asked)
  release()
  first()
  first()
  assert.deepEqual(presence.check(proven, asked), yes)
  assert.deepEqual(presence.check(proven, asked), no)
})

test('half a line, two lines in one chunk, a line over the limit, an unknown type and an extra field', async () => {
  const s = stood()
  const whole = text(line())
  await s.write(whole.slice(0, 20))
  assert.equal(s.pressed.length, 0)
  await s.write(whole.slice(20))
  assert.equal(s.pressed.length, 1)
  await s.write(text(line({handoff: OTHER})) + text(line({decision: 'decline'})))
  assert.deepEqual(s.pressed.slice(1).map(call => [call.input.handoff, call.input.decision]),
    [[OTHER, 'approve'], [HANDOFF, 'decline']])

  // At most 65,536 bytes before the line feed.
  const padded = size => {
    const bare = JSON.stringify(line())
    return bare.slice(0, -1) + ' '.repeat(size - bare.length) + '}\n'
  }
  await s.write(padded(65536))
  assert.equal(s.pressed.length, 4)
  await s.write(padded(65537))
  assert.equal(s.pressed.length, 4)
  // A long line that comes in parts is dropped to its line feed, and the next line is read.
  await s.write('x'.repeat(50000))
  await s.write('x'.repeat(50000))
  await s.write(JSON.stringify(line()))
  assert.equal(s.pressed.length, 4)
  await s.write('\n' + text(line()))
  assert.equal(s.pressed.length, 5)

  const {shown, ...short} = line()
  const wrong = [line({type: 'approve'}), {...line(), note: 'x'}, short, line({handoff: 'hand_1'}), line({handoff: 5}),
    line({digest: null}), line({decision: 'save'}), line({shown: FILE}), line({shown: [5]}), [line()], null, 'press']
  for (const value of wrong) await s.write(text(value))
  await s.write('not JSON\n\n')
  await s.write(Buffer.from([0xff, 0xfe, 0x0a]))
  assert.equal(s.pressed.length, 5)
  await s.write(text(line({shown: [FILE]})))
  assert.equal(s.pressed.length, 6)
  await s.door.idle()
})

test('a line is answered as the app with its proof, and its hold ends with the answer', async () => {
  const s = stood()
  await s.write(text(line({shown: [FILE]})))
  await s.door.idle()
  const [call] = s.pressed
  assert.deepEqual(call.proof, yes)
  assert.deepEqual(call.channel, proven)
  assert.deepEqual(call.requester, {id: 'owner'})
  assert.deepEqual(call.input, {handoff: HANDOFF, digest: DIGEST, decision: 'approve', choice: null, text: null,
    shown: [FILE]})
  assert.ok(call.signal instanceof AbortSignal)

  // An answer that never asked presence leaves no hold behind.
  const real = createPresence(), input = new PassThrough()
  createPressDoor({contract: {answer: async () => ({})}, stamp: () => ({ok: true, requester: {}}), channel: appChannel,
    presence: real, input})
  input.write(text(line()))
  await tick()
  await tick()
  assert.deepEqual(real.check(proven, asked), no)
})

test('a second press does not wait for a slow first one', async () => {
  let finish
  const s = stood({answer: call => call.input.handoff === HANDOFF ? new Promise(resolve => { finish = resolve }) : {}})
  await s.write(text(line()))
  const second = text(line({handoff: OTHER}))
  await s.write(second.slice(0, 9))
  await s.write(second.slice(9))
  assert.deepEqual(s.pressed.map(call => call.input.handoff), [HANDOFF, OTHER])
  let idle = false
  const waited = s.door.idle().then(() => { idle = true })
  await tick()
  assert.equal(idle, false)
  finish({})
  await waited
})

test('the reader logs nothing of a line', async t => {
  const written = []
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
    t.mock.method(console, name, (...args) => written.push(args))
  for (const stream of [process.stdout, process.stderr]) {
    const real = stream.write.bind(stream)
    t.mock.method(stream, 'write', (chunk, ...rest) => {
      // The test runner reports over stdout too: only what holds a part of a line counts.
      if (/secret-of-a-line/.test(String(chunk))) written.push(chunk)
      return real(chunk, ...rest)
    })
  }
  let fail = true
  const s = stood({answer: async () => { if (fail) throw new Error('secret-of-a-line') }})
  await s.write('secret-of-a-line\n')
  await s.write(text({...line(), note: 'secret-of-a-line'}))
  await s.write('secret-of-a-line'.repeat(5000) + '\n')
  await s.write(text(line({digest: 'secret-of-a-line'})))
  await s.door.idle()
  // A fault of one ends nothing.
  fail = false
  await s.write(text(line()))
  await s.door.idle()
  assert.equal(s.pressed.length, 2)
  assert.deepEqual(written, [])
})

test('a door that is closed reads no more', async () => {
  const s = stood()
  s.door.close()
  await s.write(text(line()))
  assert.equal(s.pressed.length, 0)
})

// ---- the card as lines

const full = {
  v: 1, title: 'Run a task', label: 'atlas', agent: 'Atlas Agent', action: 'tasks.run',
  target: {kind: 'note', id: 'note_1', name: {kind: 'note', value: 'Release plan'}},
  reads: 'You and the connected agent', machine: 'machine-1', provider: 'claude', model: 'opus', effort: 'medium',
  mode: 'ask', ceiling: {calls: 3, wallMs: 1000, outputBytes: 0, hold: 'soft'}, bytes: 12,
  patch: {digest: 'd', title: 'New title', changes: [{op: 'add'}]}, text: 'First line.\nSecond line.',
  fields: [{name: 'kind', value: 'check'}, {name: 'count', value: '2'}],
  files: [{name: 'text.txt', bytes: 2001, sha: FILE}], addresses: ['https://site.example/a?b=1', 'https://site.example/c'],
  choices: [{id: 'one', label: 'First'}, {id: 'two', label: 'Second'}],
  references: [{kind: 'note', id: 'note_2', revision: 1, sha: 's'}], chatRevision: 4, control: 'press', expires: 9
}
const held = (card, extra = {}) =>
  ({handoff: HANDOFF, state: 'open', control: 'press', digest: DIGEST, card, ...extra})

test('every field of a CARD has a line or is named as left out, and an unknown field gives no card', async () => {
  const s = stood({item: held(full)})
  const shown = await s.door.card(HANDOFF)
  assert.deepEqual(s.inspected[0].input, {handoff: HANDOFF, wait: 0})
  assert.deepEqual([s.inspected[0].channel, s.inspected[0].requester], [appChannel, {id: 'owner'}])
  const lines = [
    ['Agent', 'Atlas Agent'], ['Action', 'tasks.run'], ['Target', 'note note_1\nRelease plan'],
    ['Address', 'https://site.example/a?b=1'], ['Address', 'https://site.example/c'],
    ['Goal', 'First line.\nSecond line.'], ['Field: kind', 'check'], ['Field: count', '2'],
    ['Change', '{"changes":[{"op":"add"}],"digest":"d","title":"New title"}'], ['Machine', 'machine-1'],
    ['Provider', 'claude'], ['Model', 'opus'], ['Effort', 'medium'], ['Mode', 'ask'],
    ['Limits', '{"calls":3,"hold":"soft","outputBytes":0,"wallMs":1000}'],
    ['Who reads the result', 'You and the connected agent'], ['Size', '12'],
    ['Reference', '{"id":"note_2","kind":"note","revision":1,"sha":"s"}'], ['Choice', 'First (one)'],
    ['Choice', 'Second (two)'], ['Long text', 'text.txt (2001 bytes)'], ['Answer', 'Approve or decline']
  ].map(([label, value]) => ({label, text: value}))
  assert.deepEqual(shown, {handoff: HANDOFF, digest: DIGEST, title: 'Run a task', label: 'atlas', lines, files: [FILE]})

  const bare = {...full, label: null, agent: null, action: null, target: {kind: 'machine', id: 'm', name: null},
    machine: null, provider: null, model: null, effort: null, mode: null,
    ceiling: {calls: 0, wallMs: 0, outputBytes: 0, hold: 'none'}, bytes: 0, patch: null, text: null, fields: [], files: [],
    addresses: [], choices: [], references: []}
  const least = await stood({item: held(bare)}).door.card(HANDOFF)
  assert.deepEqual([least.label, least.files], [null, []])
  assert.deepEqual(least.lines.map(one => [one.label, one.text]), [['Target', 'machine m'],
    ['Who reads the result', 'You and the connected agent'], ['Size', '0'], ['Answer', 'Approve or decline']])
  // A ceiling with a hold is shown, although its numbers are 0.
  const soft = await stood({item: held({...bare, ceiling: {...bare.ceiling, hold: 'hard'}})}).door.card(HANDOFF)
  assert.ok(soft.lines.some(one => one.label === 'Limits'))

  assert.equal(await stood({item: held({...full, surprise: null})}).door.card(HANDOFF), null)
})

test('there is no card for another handoff, a closed one, another control, or a caller who is refused', async () => {
  for (const item of [null, held(full, {handoff: OTHER}), held(full, {state: 'answered'}),
    held(full, {control: 'save-discard'}), held(null)])
    assert.equal(await stood({item}).door.card(HANDOFF), null)
  const refused = stood({item: held(full), stamp: () => ({ok: false, code: 'not_connected'})})
  assert.equal(await refused.door.card(HANDOFF), null)
  await refused.write(text(line()))
  assert.deepEqual([refused.inspected.length, refused.pressed.length], [0, 0])
})

// ---- one round over the world, with the real engine and this presence

// An agent has asked for a task and its start card is open.
async function waiting(goal) {
  const built = forEngine('machine-run', 'agent')
  const presence = createPresence()
  const world = await createWorld({fixture: built,
    modules: {'tests/simulator/web.js': {...webModule, presence: () => presence}}})
  const {contract, stamp, toolCall, clock} = world
  const robot = agent({contract, stamp, toolCall, clock, label: 'atlas', door: 'local', scopes: ['ask']})
  const {action, input} = built.request
  const shown = await robot.command({action, input: goal ? {...input, goal} : input})
  assert.equal(shown.state, 'waiting')
  const channel = {...appChannel, account: built.accounts[0], constellation: built.constellation,
    workspace: built.workspaces[0].id, machine: built.coordinator}
  const pipe = new PassThrough()
  const door = createPressDoor({contract, stamp, channel, presence, input: pipe})
  const {handoff} = shown.waiting, {view} = world.parts.journal
  const send = async value => {
    pipe.write(text(value))
    await tick()
    await answered(clock, door.idle())
  }
  // What a call that says it has the proof gets, with no line behind it.
  const claim = value => {
    const claimed = {...channel, proof: 'os-prompt'}
    const {type, ...rest} = value
    return contract.answer({channel: claimed, requester: stamp(claimed).requester,
      input: {...rest, choice: null, text: null}, signal: new AbortController().signal})
  }
  const card = await door.card(handoff)
  const press = (extra = {}) => ({type: 'press', handoff, digest: card.digest, decision: 'approve', shown: card.files,
    ...extra})
  const open = () => view.handoff(handoff).state === 'open'
  return {world, door, send, claim, card, press, open, view, handoff, run: view.handoff(handoff).run}
}

test("a line approves a connection's card, and the receipt's approver says app and os-prompt", async () => {
  const w = await waiting()
  try {
    assert.equal(w.card.handoff, w.handoff)
    await w.send(w.press())
    assert.equal(w.open(), false)
    for (let turn = 0; turn < 600 && !w.view.receipts(w.run).length; turn++) {
      await tick()
      await w.world.clock.advance(100)
    }
    const [receipt] = w.view.receipts(w.run)
    assert.deepEqual([receipt.approver.surface, receipt.approver.proofClass], ['app', 'os-prompt'])
    assert.equal(await w.door.card(w.handoff), null)
  } finally { await w.world.close() }
})

test('a decline works the same way', async () => {
  const w = await waiting()
  try {
    await w.send(w.press({decision: 'decline', shown: []}))
    const record = w.view.handoff(w.handoff)
    assert.deepEqual([record.state, record.decision, record.surface, record.proofClass],
      ['answered', 'decline', 'app', 'os-prompt'])
    assert.equal(w.world.report().launches, 0)
  } finally { await w.world.close() }
})

test('refused with the card still open: no line, another digest, another handoff, a missing file, a call of answer that claims the proof without a line',
  async () => {
    const goal = 'A long synthetic goal. '.repeat(100)
    const w = await waiting(goal)
    try {
      assert.equal(w.card.files.length, 1)
      assert.ok(w.card.lines.some(one => one.label === 'Goal' && one.text === goal))
      assert.equal(w.open(), true, 'no line')
      for (const [name, value] of [['another digest', w.press({digest: OTHER_DIGEST})],
        ['another handoff', w.press({handoff: OTHER})], ['a missing file', w.press({shown: []})]]) {
        await w.send(value)
        assert.equal(w.open(), true, name)
      }
      const claimed = await answered(w.world.clock, w.claim(w.press()))
      assert.equal(claimed.problem, 'needs_person')
      assert.equal(w.open(), true)
      // The same press as a line is taken, so what was refused above was refused for what it lacked.
      await w.send(w.press())
      assert.equal(w.open(), false)
    } finally { await w.world.close() }
  })

test('the same line again returns the decision that stands and writes nothing', async () => {
  const w = await waiting()
  try {
    await w.send(w.press({decision: 'decline', shown: []}))
    await tick()
    const before = w.world.report().writes.appends
    await w.send(w.press({decision: 'decline', shown: []}))
    assert.equal(w.world.report().writes.appends, before)
    assert.deepEqual([w.view.handoff(w.handoff).state, w.view.handoff(w.handoff).decision], ['answered', 'decline'])
  } finally { await w.world.close() }
})
