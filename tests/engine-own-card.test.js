// A device answers the card of what it asked for itself (Contract H), and a chat that is withheld stays off the
// portal (Contract Q, the data rule). All of it is synthetic.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {createAccess} from '../hub/connections.js'
import {createHandoffs} from '../hub/engine-handoffs.js'
import {createIsolation} from '../hub/engine-isolation.js'
import {createStore} from './simulator/store.js'
import {app, portal} from './simulator/surfaces.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {answered, createWorld} from './simulator/world.js'

const {moves} = contract
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const [account, member, constellation, workspace, machine, phone, otherPhone] = Array.from({length: 7}, (_, n) => id(n + 1))
const connection = 'conn_' + 'a'.repeat(32)

const who = (kind, requesterId, extra = {}) => contract.requester({kind, id: requesterId,
  account: {id: account, standing: 'owner'}, constellation, workspace, machine, grant: 'none', origin: 'none',
  author: {kind: 'owner', id: account, label: 'none'}, ...extra})
const phoneOwner = who('device', phone, {machine: phone})
const channel = (via, proof = null) => ({via, account: {id: account, standing: 'owner'}, constellation, workspace,
  machine, deviceClass: 'phone', shares: 0, label: null, handle: null, capability: null, peer: null, insideRun: false,
  proof})
const ref = r => ({kind: r.kind, id: r.id, account: r.account.id, machine: r.machine, grant: r.grant, origin: r.origin})

// A run that a requester asked for, with one card that is open.
async function cards() {
  let count = 0, now = 0
  const clock = {now: () => ++now, sleep: async () => {}}
  const newId = prefix => prefix + (++count)
  const journal = openJournal({store: createStore({clock}), clock, moves, versions: [1, 0]})
  const {view} = journal
  const handoffs = createHandoffs({clock, access: createAccess({clock}), presence: {check: () => ({ok: false})}, newId})
  const write = (requester, {entries = [], changes = []}) => journal.transact(() => ({changes, entries:
    entries.map(entry => ({epoch: 1, workspace, account, requester: ref(requester), run: null, step: null,
      operation: null, ...entry}))}))

  async function raise(asker, {operationAs = asker} = {}) {
    const run = newId('run_'), operation = newId('op_')
    await write(asker, {entries: [{type: 'run.opened', run, operation, chat: newId('chat_'), turn: null, kind: 'command',
      parent: null, contract: 1, registry: 1, asked: [0], deadline: null, automation: null, draftedBy: null}]})
    await write(operationAs, {entries: [{type: 'operation.reserved', run, operation, action: 'tasks.run', version: 1,
      target: {kind: 'machine', id: machine, revision: null}, digest: identity.sha({operation}), input: newId('text_'),
      chat: null, origin: 'none', keySha: null, minted: false, separateFrom: null, deadline: null, base: null,
      commit: null, admission: {via: 'device', connection: 'none', grant: 'none', epoch: 1, registry: 1, switches: null,
        standing: 'owner', constellation, review: false, at: 1}}]})
    const card = {v: 1, title: 'A card', files: [], choices: []}
    const made = handoffs.raise(view, {run, step: 0, operation, class: 'approval', reason: null,
      target: {kind: 'machine', id: machine, revision: null}, card, digest: identity.sha(card), pinned: [],
      decline: null, prompt: null, expires: 100000, control: 'press', candidates: null, private: false,
      answerers: 'owner'})
    await write(asker, made)
    return {handoff: made.handoff, digest: identity.sha(card)}
  }
  const answer = ({handoff, digest}, requester, via) => handoffs.answer(view, {handoff, digest, decision: 'approve',
    choice: null, text: null, shown: [], requester, channel: via})
  return {journal, raise, answer}
}

test('a phone answers the card of its own run and of no other: the card of a run that the portal or another phone asked for is needs_person. A card with a connection behind it is needs_person. A schedule, a member and a paired agent answer nothing, as before', async () => {
  const w = await cards()
  const phoneVia = channel('device')
  const own = w.answer(await w.raise(phoneOwner), phoneOwner, phoneVia)
  assert.deepEqual([own.ok, own.first, own.entries[0].surface, own.entries[0].proofClass, own.entries[0].by.id],
    [true, true, 'device', 'none', phone])

  const needsPerson = (card, requester, via, label) => {
    const result = w.answer(card, requester, via)
    assert.deepEqual([result.ok, result.code, result.entries], [false, 'needs_person', []], label)
  }
  needsPerson(await w.raise(who('web', 'pairing_1')), phoneOwner, phoneVia, 'asked by the portal')
  needsPerson(await w.raise(who('device', otherPhone, {machine: otherPhone})), phoneOwner, phoneVia, 'another phone')
  needsPerson(await w.raise(who('coordinator', machine)), phoneOwner, phoneVia, 'asked by the app')

  // A connection behind the run, or behind the operation that the card is of.
  const behind = who('device', phone, {grant: 1, origin: {connection, grant: 1}})
  needsPerson(await w.raise(behind), phoneOwner, phoneVia, 'a connection behind the run')
  needsPerson(await w.raise(phoneOwner, {operationAs: behind}), phoneOwner, phoneVia, 'a connection behind the card')

  const mine = await w.raise(phoneOwner)
  needsPerson(mine, who('schedule', phone), channel('schedule'), 'a schedule')
  needsPerson(mine, who('device', phone, {account: {id: member, standing: 'member'}}), phoneVia, 'a member')
  needsPerson(mine, who('device', phone, {account: {id: account, standing: 'member'}}), phoneVia, 'a member standing')
  for (const via of ['local', 'paired', 'hosted', 'bridge']) needsPerson(mine, phoneOwner, channel(via), via)
  const paired = who('connection', connection, {grant: 1, origin: {connection, grant: 1},
    author: {kind: 'connection', id: connection, label: 'none'}})
  const agent = w.answer(mine, paired, channel('paired'))
  assert.deepEqual([agent.ok, agent.entries], [false, []])
  await w.journal.close()
})

test('a press of a phone goes through the gate and the engine for its own run alone', async () => {
  const edit = forEngine('machine-run-prompt-denied', 'app')
  const made = await createWorld({fixture: edit})
  const deps = {contract: made.contract, stamp: made.stamp, clock: made.clock}
  const device = machineId => app({...deps, channel: {via: 'device', deviceClass: 'phone', machine: machineId,
    proof: null}})
  const mine = device(phone), other = device(otherPhone)
  const ask = surface => answered(made.clock, surface.command({action: 'tasks.run',
    input: edit.request.input}))

  const asked = await ask(mine)
  assert.equal(asked.state, 'waiting', JSON.stringify(asked))
  const {handoff} = asked.waiting
  // A phone lists no cards: it reads its own by the handoff that its answer names.
  const card = (await mine.read({handoff, wait: 0})).data.find(item => item.kind === 'card').value
  const channelOfOther = {via: 'device', account: edit.accounts[0], constellation: edit.constellation,
    workspace: edit.workspaces[0].id, machine: otherPhone, deviceClass: 'phone', shares: 0, label: null, handle: null,
    capability: null, peer: null, insideRun: false, proof: null}
  const who = made.stamp(channelOfOther)
  assert.equal(who.ok, true)
  const refused = await answered(made.clock, made.contract.answer({channel: channelOfOther, requester: who.requester,
    signal: new AbortController().signal,
    input: {handoff, digest: card.digest, decision: 'approve', choice: null, text: null, shown: []}}))
  assert.equal(refused.problem, 'needs_person', JSON.stringify(refused))

  const pressed = await answered(made.clock, mine.choose({handoff, choice: card.card.choices[0].id}))
  assert.equal(pressed.problem, null, JSON.stringify(pressed))
  assert.equal(made.parts.journal.view.handoff(handoff).surface, 'device')
  await made.close()

  // The script of the provider plays one launch, so the run that the portal asked for has a world of its own.
  const next = await createWorld({fixture: edit})
  const over = {contract: next.contract, stamp: next.stamp, clock: next.clock}
  const fromPortal = await answered(next.clock, portal(over).command({action: 'tasks.run', input: edit.request.input}))
  const its = fromPortal.waiting.handoff
  const late = app({...over, channel: {via: 'device', deviceClass: 'phone', machine: phone, proof: null}})
  const not = await answered(next.clock, late.press({handoff: its, decision: 'decline'}))
  assert.notEqual(not.problem, null, JSON.stringify(not))
  assert.equal(next.parts.journal.view.handoff(its).state, 'open')
  await next.close()
})

test('a row of kind chat or file with withheld true: not_found for the portal and for a connection, read by the app and by a schedule. Every other kind is as before', () => {
  const rights = {universes: 'all', scopes: new Set(contract.scopes), automations: 'all',
    targets: new Map(contract.scopes.map(scope => [scope, 'all']))}
  const {mayRead} = createIsolation({access: {rights: () => rights}})
  const by = {kind: 'owner', id: account, label: 'none'}
  const row = (kind, extra = {}) => ({kind, id: id(100), revision: 1, title: 'Synthetic', account, workspace, author: by,
    draftedBy: null, withheld: true, restrictedTo: 'none', draftOf: 'none', ownerOfChat: 'none', universe: 'none',
    status: 'known', operation: null, digest: null, body: {}, ...extra})
  const readers = {
    portal: who('web', 'pairing_1'),
    connection: who('connection', connection, {grant: 1, origin: {connection, grant: 1},
      author: {kind: 'connection', id: connection, label: 'none'}}),
    app: who('coordinator', machine),
    schedule: who('schedule', 'schedule_1')
  }
  const read = item => Object.entries(readers).filter(([, r]) => mayRead({row: () => null}, r, item, []) === true)
    .map(([name]) => name)
  for (const kind of ['chat', 'file']) {
    assert.deepEqual(read(row(kind)), ['app', 'schedule'], kind)
    assert.deepEqual(read(row(kind, {withheld: false})), ['portal', 'connection', 'app', 'schedule'], kind)
  }
  for (const kind of ['note', 'media', 'automation', 'schedule', 'goal', 'universe-entry'])
    assert.deepEqual(read(row(kind)), ['portal', 'app', 'schedule'], kind)
})
