import assert from 'node:assert/strict'
import {createPublicKey, verify as verifyBytes} from 'node:crypto'
import {test} from 'node:test'
import {checkProof, fencedLink, guard, prove, sign, verify} from '../../hub/engine-fence.js'
import {canonical, sha} from '../../hub/engine-identity.js'
import {random} from '../support/clock.js'
import {keyPair} from '../support/keys.js'
import {portal} from '../support/portal.js'

const bytes = random('fence')
const authority = keyPair(bytes)
const stranger = keyPair(bytes)
const host = keyPair(bytes)
const other = keyPair(bytes)
const root = authority.publicKey
const refused = {ok: false, code: 'coordinator_offline'}

const statementFor = (x, signer = authority) =>
  sign({workspace: 'ws-1', epoch: 2, machine: 'm-0', key: host.publicKey, ...x}, signer.privateKey)

// What a host that holds these keys puts on the wire for the machine.
async function sent({
  to = 'm-1',
  epoch = 2,
  fence = true,
  keys = host,
  statement = statementFor({epoch, key: keys.publicKey}),
  op = 'do',
  body = {n: 1}
} = {}) {
  let message
  const link = {send: async (_, out) => (message = out)}
  await fencedLink({link, epoch: () => epoch, statement: () => statement, privateKey: keys.privateKey, fence}).send(
    to,
    {id: 'msg_1', op, body}
  )
  return message
}

// A machine: what it saved and what reached its executor.
function machine({fence = true, held = null, root: trusted = root} = {}) {
  const state = {held, received: [], saves: 0}
  const made = guard({
    machine: 'm-1',
    workspace: 'ws-1',
    fence,
    root: trusted,
    load: () => state.held,
    save: value => {
      state.held = value
      state.saves++
    },
    executor: {
      receive: async message => {
        state.received.push({message, held: state.held})
        return {ok: true}
      }
    }
  })
  return Object.assign(state, {guard: made})
}

test('a host statement that was changed in any field, or signed by another authority, does not verify', () => {
  const statement = statementFor()
  assert.equal(verify(statement, root), true)
  const changed = [
    {v: 2},
    {workspace: 'ws-2'},
    {epoch: 3},
    {machine: 'm-9'},
    {key: other.publicKey},
    {signature: statementFor({epoch: 3}).signature}
  ]
  for (const change of changed) assert.equal(verify({...statement, ...change}, root), false, Object.keys(change)[0])
  assert.equal(verify(statementFor({}, stranger), root), false)
})

test('something that is no host statement does not verify and raises no fault', () => {
  const statement = statementFor()
  const {signature, ...unsigned} = statement
  const none = [null, undefined, 'statement', 7, [], {}, unsigned, {...statement, extra: 1}]
  for (const value of none) assert.equal(verify(value, root), false)
  assert.equal(verify({...statement, signature: 7}, root), false)
  assert.equal(verify(statement, 'not a key'), false)
  assert.equal(verify(statement, undefined), false)
})

test("a host's proof holds only for its nonce, its addressee, its workspace and its own key", () => {
  const statement = statementFor()
  const asked = {nonce: 'nonce-1', to: 'phone-1', statement, root, workspace: 'ws-1', atLeast: 2}
  const proof = prove({nonce: 'nonce-1', to: 'phone-1'}, host)
  assert.equal(checkProof({...asked, proof}), true)
  assert.equal(checkProof({...asked, proof, nonce: 'nonce-2'}), false)
  assert.equal(checkProof({...asked, proof, to: 'phone-2'}), false)
  assert.equal(checkProof({...asked, proof, workspace: 'ws-2'}), false)
  assert.equal(checkProof({...asked, proof: prove({nonce: 'nonce-1', to: 'phone-1'}, other)}), false)
})

test("a host's proof under an older epoch than the highest one seen does not hold", () => {
  const asked = {nonce: 'n', to: 'phone-1', statement: statementFor(), root, workspace: 'ws-1'}
  const proof = prove({nonce: 'n', to: 'phone-1'}, host)
  assert.equal(checkProof({...asked, proof, atLeast: 2}), true)
  assert.equal(checkProof({...asked, proof, atLeast: 3}), false)
})

test('every kind of message to a machine carries the epoch, and with the fence a statement and a signature', async () => {
  const statement = statementFor()
  const key = createPublicKey({key: Buffer.from(host.publicKey, 'base64'), format: 'der', type: 'spki'})
  for (const op of ['do', 'launch', 'poll', 'stop', 'answer', 'lookup', 'withdraw', 'acknowledge']) {
    const plain = await sent({op, fence: false, statement})
    assert.deepEqual(plain, {id: 'msg_1', op, body: {n: 1}, epoch: 2})
    const fenced = await sent({op, statement})
    assert.equal(fenced.epoch, 2)
    assert.deepEqual(fenced.statement, statement)
    const form = canonical(['luma.message.v1', 'm-1', 'msg_1', op, sha({n: 1}), 2])
    assert.equal(verifyBytes(null, Buffer.from(form), key, Buffer.from(fenced.proof, 'base64')), true, op)
  }
})

test('a message with the accepted epoch, and with the fence a valid proof, reaches the machine', async () => {
  for (const fence of [false, true]) {
    const at = machine({fence, held: {epoch: 2, key: fence ? host.publicKey : null}})
    const message = await sent({fence})
    assert.deepEqual(await at.guard.receive(message), {ok: true})
    assert.deepEqual(
      at.received.map(got => got.message),
      [message]
    )
  }
})

test('a message without an epoch or below the highest accepted one is refused and carries nothing out', async () => {
  for (const fence of [false, true]) {
    const held = {epoch: 2, key: fence ? host.publicKey : null}
    const at = machine({fence, held})
    const {epoch, ...unnumbered} = await sent({fence})
    assert.deepEqual(await at.guard.receive(unnumbered, {authenticated: true}), refused)
    assert.deepEqual(await at.guard.receive(await sent({fence, epoch: 1}), {authenticated: true}), refused)
    assert.deepEqual([at.received, at.saves, at.held], [[], 0, held])
  }
})

test("with no portal record, a higher epoch counts only from the coordinator's own link", async () => {
  const at = machine({fence: false, held: {epoch: 2, key: null}})
  const message = await sent({fence: false, epoch: 3})
  assert.deepEqual(await at.guard.receive(message), refused)
  assert.deepEqual(await at.guard.receive(message, {authenticated: false}), refused)
  assert.deepEqual([at.received, at.guard.epoch()], [[], 2])
  assert.deepEqual(await at.guard.receive(message, {authenticated: true}), {ok: true})
  assert.equal(at.guard.epoch(), 3)
})

test('with the fence, a higher epoch without a valid statement raises nothing', async () => {
  const held = {epoch: 2, key: host.publicKey}
  const at = machine({held})
  const {statement, proof, ...bare} = await sent({epoch: 3})
  const forged = await sent({epoch: 3, statement: statementFor({epoch: 3}, stranger)})
  for (const message of [bare, forged])
    assert.deepEqual(await at.guard.receive(message, {authenticated: true}), refused)
  assert.deepEqual([at.received, at.held, at.guard.epoch()], [[], held, 2])
})

test('a statement for another workspace or another epoch than its message is refused', async () => {
  const held = {epoch: 2, key: host.publicKey}
  const at = machine({held})
  const elsewhere = await sent({epoch: 3, statement: statementFor({epoch: 3, workspace: 'ws-2'})})
  const unequal = await sent({epoch: 3, statement: statementFor({epoch: 4})})
  for (const message of [elsewhere, unequal]) assert.deepEqual(await at.guard.receive(message), refused)
  assert.deepEqual([at.received, at.held], [[], held])
})

test('a message signed for another machine, with another body or by another key is refused', async () => {
  const at = machine({held: {epoch: 2, key: host.publicKey}})
  const message = await sent()
  const wrong = [
    await sent({to: 'm-2'}),
    {...message, body: {n: 2}},
    {...message, proof: (await sent({keys: other})).proof}
  ]
  for (const bad of wrong) assert.deepEqual(await at.guard.receive(bad), refused)
  assert.deepEqual(at.received, [])
  assert.deepEqual(await at.guard.receive(message), {ok: true})
})

test('a second host with the same epoch and another key is refused', async () => {
  const at = machine()
  assert.deepEqual(await at.guard.receive(await sent()), {ok: true})
  assert.deepEqual(await at.guard.receive(await sent({keys: other})), refused)
  assert.equal(at.received.length, 1)
  assert.deepEqual(at.held, {epoch: 2, key: host.publicKey})
})

test('an epoch saved without the fence takes the key of the first valid statement and then holds it', async () => {
  const at = machine({held: {epoch: 2, key: null}})
  assert.deepEqual(await at.guard.receive(await sent()), {ok: true})
  assert.deepEqual(at.held, {epoch: 2, key: host.publicKey})
  assert.deepEqual(await at.guard.receive(await sent({keys: other})), refused)
  assert.equal(at.received.length, 1)
})

test('a higher epoch is saved before the machine acts on its message', async () => {
  for (const fence of [false, true]) {
    const key = fence ? host.publicKey : null
    const at = machine({fence, held: {epoch: 2, key}})
    await at.guard.receive(await sent({fence, epoch: 3}), {authenticated: true})
    assert.deepEqual(
      at.received.map(got => got.held),
      [{epoch: 3, key}]
    )
  }
})

test('the highest accepted epoch still holds after the machine was started again', async () => {
  const first = machine()
  await first.guard.receive(await sent({epoch: 3}))
  const again = machine({held: JSON.parse(JSON.stringify(first.held))})
  assert.equal(again.guard.epoch(), 3)
  assert.deepEqual(await again.guard.receive(await sent({epoch: 2})), refused)
  assert.deepEqual(again.received, [])
})

test('after a promotion every write of the old host is refused, at the relay and at a paired device', async () => {
  const workspace = 'ws-1'
  const record = portal({workspace, fence: true})
  const before = {machine: 'm-0', key: host.publicKey},
    after = {machine: 'm-9', key: other.publicKey}
  await record.open({workspace, transfer: 'first_m-0', kind: 'first', from: 0, destination: before})
  const first = await record.promote({workspace, transfer: 'first_m-0', from: 0, to: 1, destination: before})
  const at = machine({root: record.root})
  assert.deepEqual(await at.guard.receive(await sent({epoch: 1, statement: first.statement})), {ok: true})

  await record.open({workspace, transfer: 'move_1', kind: 'move', from: 1, destination: after})
  const second = await record.promote({workspace, transfer: 'move_1', from: 1, to: 2, destination: after})
  assert.equal(second.ok, true)

  // At the relay: the record takes nothing from the epoch that was replaced.
  const moved = {ok: false, code: 'epoch_moved'}
  assert.deepEqual(await record.applied({workspace, ids: [], epoch: 1}), moved)
  assert.deepEqual(await record.tell({workspace, epoch: 1, live: [], route: null}), moved)
  // The carrier of a paired connection, which has seen the new host.
  const proves = (keys, statement) =>
    checkProof({
      nonce: 'n',
      to: 'connector',
      proof: prove({nonce: 'n', to: 'connector'}, keys),
      statement,
      root: record.root,
      workspace,
      atLeast: 2
    })
  assert.equal(proves(other, second.statement), true)
  assert.equal(proves(host, first.statement), false)
  assert.equal(proves(host, second.statement), false)

  // At a paired device: once it has heard the new host, the old one reaches nothing, under either number.
  assert.deepEqual(await at.guard.receive(await sent({epoch: 2, keys: other, statement: second.statement})), {ok: true})
  const late = await sent({epoch: 1, statement: first.statement})
  assert.deepEqual(await at.guard.receive(late), refused)
  assert.deepEqual(await at.guard.receive(late, {authenticated: true}), refused)
  assert.deepEqual(await at.guard.receive(await sent({epoch: 2, statement: first.statement})), refused)
  assert.deepEqual(await at.guard.receive(await sent({epoch: 2, statement: second.statement})), refused)
  assert.equal(at.received.length, 2)
})
