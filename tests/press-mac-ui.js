// A press through the app's own classes, Hub and PressPrompt, over the real pipe into a real Node process
// (Contract 3F). Only the answers of the person are made up. It compiles with swiftc, so it stands outside npm test.
import {after, test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pressOnMac} from './simulator/press-mac.js'

const skip = process.platform !== 'darwin' && 'the press of the Mac needs macOS'
const source = file => JSON.stringify(new URL(file, import.meta.url).href)

// The machine run that an agent asks for. It stands with its card open and the press door served.
const asking = `
import {request} from 'node:http'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createWorld} from ${source('./simulator/world.js')}
import {forEngine} from ${source('./simulator/fixture-scripts.js')}
import {agent, app} from ${source('./simulator/surfaces.js')}
import {realClock} from ${source('./simulator/clock.js')}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const folder = process.env.LUMA_HOME
const lines = name => existsSync(join(folder, name))
  ? readFileSync(join(folder, name), 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line)) : []

async function asking({presence, serve}) {
  const built = forEngine('machine-run', 'agent')
  const world = await createWorld({fixture: built, clock: realClock(), presence})
  const {contract, stamp, toolCall, clock} = world
  const door = serve({contract, stamp})
  const robot = agent({contract, stamp, toolCall, clock, label: 'atlas', door: 'local', scopes: ['ask']})
  const owner = app({contract, stamp, clock})
  const shown = await robot.command(built.request)
  let card
  while (!(card = (await owner.waiting()).find(value => value.handoff === shown.waiting.handoff))) await sleep(100)
  return {world, door, card, built}
}
`

const approving = asking + `
export default async ({presence, serve, asked}) => {
  const {world, door, card, built} = await asking({presence, serve})
  const {contract, stamp} = world, {view} = world.parts.journal
  const {handoff, digest} = card, {run} = view.handoff(handoff)

  // The card route, asked by this process itself, which holds what the app gave it.
  const {port} = JSON.parse(readFileSync(join(folder, 'press.json'), 'utf8'))
  const status = (id, headers) => new Promise((resolve, reject) => {
    request({host: '127.0.0.1', port, path: '/v1/host/card/' + id, headers, agent: false},
      response => { response.resume(); resolve(response.statusCode) }).on('error', reject).end()
  })
  const bearer = 'Bearer ' + process.env.LUMA_MAC_TOKEN
  const native = bearer + '.' + process.env.LUMA_MAC_PERMISSIONS_PROOF
  const route = {
    native: await status(handoff, {authorization: native}),
    bearer: await status(handoff, {authorization: bearer}),
    origin: await status(handoff, {authorization: native, origin: 'http://127.0.0.1:' + port}),
    unknown: await status('hand_' + 'z'.repeat(32), {authorization: native})
  }

  // What a call that says it has the proof gets, with no line behind it.
  const channel = {via: 'app', account: built.accounts[0], constellation: built.constellation,
    workspace: built.workspaces[0].id, machine: built.coordinator, deviceClass: 'desktop', shares: 0, label: null,
    handle: null, capability: null, peer: null, insideRun: false, proof: 'os-prompt'}
  const answer = await contract.answer({channel, requester: stamp(channel).requester,
    input: {handoff, digest, decision: 'approve', choice: null, text: null, shown: card.card.files.map(f => f.sha)},
    signal: new AbortController().signal})
  const claimed = {problem: answer.problem, state: view.handoff(handoff).state}

  asked(handoff)
  while (!view.receipts(run).length) await sleep(100)
  await door.idle()
  const [receipt] = view.receipts(run)
  const seen = {handoff, state: view.handoff(handoff).state, approver: receipt.approver, route, claimed,
    pids: [process.pid, process.ppid], folder}
  await world.close()
  return seen
}
`

const refusing = asking + `
export default async ({presence, serve, asked}) => {
  let sent = 0
  const {world, card} = await asking({presence, serve})
  process.stdin.on('data', chunk => { sent += chunk.length })
  const {view} = world.parts.journal, {handoff} = card
  asked(handoff)
  while (!lines('presses.jsonl').length) await sleep(100)
  // A line written before the answer of the app would be here by now.
  await sleep(500)
  const seen = {handoff, sent, state: view.handoff(handoff).state,
    receipts: view.receipts(view.handoff(handoff).run).length}
  await world.close()
  return seen
}
`

const throwing = `export default async () => { throw new Error('the scenario failed on purpose') }\n`

const folder = await mkdtemp(join(tmpdir(), 'luma-press-scenarios-'))
after(() => rm(folder, {recursive: true, force: true}))

async function run(name, text, answer) {
  const scenario = join(folder, name + '.mjs')
  await writeFile(scenario, text)
  return pressOnMac({scenario, answer})
}
let approved
const yes = () => approved ??= run('approving', approving, 'yes')

test('yes: the card is approved, the run goes on, and the approver says app and os-prompt', {skip}, async t => {
  const {presses, result} = await yes()
  assert.deepEqual(presses, [{handoff: result.handoff, outcome: 'sent'}])
  assert.notEqual(result.state, 'open')
  assert.deepEqual([result.approver.surface, result.approver.proofClass], ['app', 'os-prompt'])
  t.diagnostic('approver: ' + JSON.stringify(result.approver))
})

test('no: nothing is sent and the card is still open', {skip}, async () => {
  const {presses, result} = await run('refusing', refusing, 'no')
  assert.deepEqual(presses, [{handoff: result.handoff, outcome: 'cancelled'}])
  assert.deepEqual([result.sent, result.state, result.receipts], [0, 'open', 0])
})

test('the hub was started with the debugger switched off, which its own process says', {skip}, async () => {
  const {execArgv} = await yes()
  assert.ok(execArgv.includes('--disable-sigusr1'), JSON.stringify(execArgv))
})

test('the card route refuses the bearer alone, a request with an Origin and an unknown handoff', {skip}, async () => {
  const {result} = await yes()
  assert.deepEqual(result.route, {native: 200, bearer: 404, origin: 404, unknown: 404})
})

test('a call of answer inside the host that claims the proof is refused', {skip}, async () => {
  const {result} = await yes()
  assert.deepEqual(result.claimed, {problem: 'needs_person', state: 'open'})
})

test('both processes have ended afterwards, and the temporary folder is gone', {skip}, async () => {
  const {result} = await yes()
  assert.equal(result.pids.length, 2)
  for (const pid of result.pids) assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'}, String(pid))
  assert.equal(existsSync(result.folder), false)
})

test('a scenario that throws makes pressOnMac reject with its message', {skip}, async () => {
  await assert.rejects(run('throwing', throwing, 'yes'), {message: 'the scenario failed on purpose'})
})
