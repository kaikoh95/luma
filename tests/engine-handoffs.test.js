import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {createOperations} from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {createHandoffs} from '../hub/engine-handoffs.js'
import {createStore} from './simulator/store.js'
import {doubles, sameShape} from './simulator/doubles.js'

const {limits, moves} = contract
const account = '11111111-1111-4111-8111-111111111111'
const constellation = '22222222-2222-4222-8222-222222222222'
const workspace = '33333333-3333-4333-8333-333333333333'
const machine = '44444444-4444-4444-8444-444444444444'

const who = (kind, id, extra = {}) => contract.requester({kind, id, account: {id: account, standing: 'owner'}, constellation,
  workspace, machine, grant: 'none', origin: 'none', author: {kind: 'owner', id: account, label: 'none'}, ...extra})
const appOwner = who('coordinator', machine)
const webOwner = who('web', 'pairing_1')
const agent = (id = 'conn_1') => who('connection', id, {grant: 1, origin: {connection: id, grant: 1},
  author: {kind: 'connection', id, label: 'none'}})

const channel = (via, proof = null) => ({via, account: {id: account, standing: 'owner'}, constellation, workspace, machine,
  deviceClass: 'desktop', shares: 0, label: null, handle: null, capability: null, peer: null, insideRun: false, proof})
const app = channel('app', 'os-prompt')
const portal = channel('portal', 'passport-session')

const ref = r => ({kind: r.kind, id: r.id, account: r.account.id, machine: r.machine, grant: r.grant, origin: r.origin})
const textRow = (id, text) => ({table: 'texts', id, value: {id, author: {kind: 'luma', id: 'none', label: 'none'}, text,
  bytes: Buffer.byteLength(text), sha: identity.sha(Buffer.from(text))}})
const noteRow = (id, revision) => ({table: 'notes', id, value: {kind: 'note', id, revision, title: 'Synthetic', account,
  workspace, author: {kind: 'owner', id: account, label: 'none'}, draftedBy: null, withheld: false, restrictedTo: 'none',
  draftOf: 'none', ownerOfChat: 'none', universe: 'none', status: 'known', operation: null, digest: null,
  body: {text: 'A synthetic line.', diagrams: [], published: null}}})

async function world({presence} = {}) {
  const made = doubles({lib: {contract, identity, registry}})
  const {ports, parts} = made
  const clock = ports.clock
  const store = createStore({clock})
  const journal = openJournal({store, clock, moves, versions: [contract.contractVersion, contract.contractVersion - 1]})
  const operations = createOperations({clock, secret: ports.secret, limits})
  const handoffs = createHandoffs({clock, access: parts.access, operations, cards: parts.cards, presence: presence ?? ports.presence,
    newId: ports.newId, limits})

  const head = r => ({epoch: 1, workspace, account, requester: ref(r), run: null, step: null, operation: null})
  // Appends what a part returned, as its caller would.
  const write = (r, result) => journal.transact(() => ({
    entries: (result.entries ?? []).map(entry => ({...head(r), ...entry})), changes: result.changes ?? [], value: result}))
  const view = journal.view

  // One run with one step, waiting on nothing yet.
  async function open({requester = appOwner, action = 'tasks.run', chat = ports.newId('chat_'), target, stepState} = {}) {
    const run = ports.newId('run_'), operation = ports.newId('op_'), input = ports.newId('text_')
    await write(requester, {entries: [
      {type: 'run.opened', run, operation, chat, turn: null, kind: 'command', parent: null, contract: 1, registry: 1,
        asked: [0], deadline: null, automation: null, draftedBy: null},
      {type: 'operation.reserved', run, operation, action, version: 1,
        target: target ?? {kind: 'machine', id: machine, revision: null}, digest: identity.sha({operation}), input,
        chat: null, origin: 'connection', keySha: null, minted: false, separateFrom: null, deadline: null, base: null,
        commit: null, admission: {via: 'local', connection: 'none', grant: 'none', epoch: 1, registry: 1, switches: null,
          standing: 'owner', constellation, review: false, at: clock.now()}},
      {type: 'step.opened', run, step: 0, operation, index: 0, action, title: 'A step', required: true, machine: null,
        provider: null, inputRevision: null}
    ], changes: [textRow(input, '{}')]})
    if (stepState) await move(run, stepState.to, stepState.reason)
    return {run, operation, chat, requester}
  }
  async function move(run, to, reason = null) {
    await write(appOwner, {entries: [0, 'run'].map(of => ({type: 'state', run, of, reason, to,
      from: of === 'run' ? view.run(run).state : view.steps(run)[0].state}))})
  }

  const cardOf = (extra = {}) => ({v: 1, title: 'A card', files: [], choices: [], ...extra})
  const spec = (held, extra = {}) => {
    const card = extra.card ?? cardOf()
    return {run: held.run, step: 0, operation: held.operation, class: 'approval', reason: null,
      target: {kind: 'machine', id: machine, revision: null}, card, digest: identity.sha(card), pinned: [], decline: null,
      prompt: null, expires: clock.now() + limits.cardMs, control: 'press', private: false, answerers: 'owner',
      candidates: [], ...extra}
  }
  // Raises on a run and moves it to waiting, as the append that holds a raise does.
  async function raise(held, extra) {
    const given = spec(held, extra)
    const result = handoffs.raise(view, given)
    await write(held.requester, result)
    if (result.ok && view.run(held.run).state === 'running') await move(held.run, 'waiting')
    return {...result, given}
  }
  async function answer(raised, {requester = appOwner, via = app, decision = 'approve', ...rest} = {}) {
    const result = handoffs.answer(view, {handoff: raised.handoff, digest: raised.given.digest, decision, choice: null,
      text: null, shown: [], requester, channel: via, ...rest})
    if (result.ok) await write(view.operation(raised.given.operation).requester.kind === 'connection' ? agent() : appOwner, result)
    return result
  }
  const draftPin = async (held, note = 'note_1') => {
    const draft = 'draft_' + held.operation.slice(3), patchDigest = identity.sha({note, draft})
    await write(held.requester, {entries: [{type: 'draft.staged', run: held.run, step: 0, operation: held.operation, draft,
      target: {kind: 'note', id: note, revision: 1}, base: 1, patch: ports.newId('text_'), patchDigest,
      author: {kind: 'owner', id: account, label: 'none'}, expires: clock.now() + limits.drafts.days * 86400000}],
      changes: [noteRow(note, 1)]})
    return {draft, pinned: [{kind: 'note', id: note, revision: 1, sha: identity.sha({})},
      {kind: 'draft', id: draft, revision: null, sha: patchDigest}]}
  }
  const draftCard = (held, pin) => ({class: 'save', control: 'save-discard', pinned: pin.pinned,
    target: {kind: 'note', id: 'note_1', revision: 1}, expires: clock.now() + limits.drafts.days * 86400000})

  return {made, ports, parts, clock, journal, view, handoffs, operations, write, open, move, raise, answer, draftPin,
    draftCard, cardOf, spec}
}

test("only the app and the owner's portal can press", async () => {
  const w = await world()
  for (const [requester, via] of [[appOwner, app], [webOwner, portal]]) {
    const raised = await w.raise(await w.open())
    assert.equal((await w.answer(raised, {requester, via})).ok, true)
    assert.equal(w.view.handoff(raised.handoff).surface, via.via)
  }
  // A card of conn_1, so that its own connection is refused for the channel and not for the ownership.
  const raised = await w.raise(await w.open({requester: agent()}))
  const refused = [
    [who('device', 'dev_1'), channel('device', 'os-prompt')],
    [agent(), channel('local', 'os-prompt')], [agent(), channel('paired', 'os-prompt')], [agent(), channel('hosted', 'passport-session')],
    [who('run', 'run_x'), channel('bridge', 'os-prompt')],
    [who('schedule', 'sch_1'), channel('schedule', 'os-prompt')],
    // A credential that claims to be the owner does not help where the channel is no owner surface.
    [appOwner, channel('device', 'os-prompt')], [appOwner, channel('local', 'os-prompt')],
    [who('coordinator', machine, {account: {id: account, standing: 'member'}}), app],
    [who('coordinator', machine, {origin: {connection: 'conn_1', grant: 1}}), app]
  ]
  for (const [requester, via] of refused) {
    const result = await w.answer(raised, {requester, via})
    assert.deepEqual([result.ok, result.code, result.entries], [false, 'needs_person', []], `${requester.kind} ${via.via}`)
  }
  w.made.set('access.may', false)
  assert.equal((await w.answer(raised)).code, 'needs_person')
  assert.equal(w.view.handoff(raised.handoff).state, 'open')
})

test("a connection's card needs proof of presence, and the receipt records which", async () => {
  const w = await world()
  const mine = () => w.open({requester: agent()})
  for (const [requester, via, proofClass] of [[appOwner, app, 'os-prompt'], [webOwner, portal, 'passport-session']]) {
    const raised = await w.raise(await mine())
    for (const bare of [{...via, proof: null}, {...via, proof: via === app ? 'passport-session' : 'os-prompt'}])
      for (const decision of ['approve', 'decline'])
        assert.equal((await w.answer(raised, {requester, via: bare, decision})).code, 'needs_person')
    assert.equal((await w.answer(raised, {requester, via})).ok, true)
    const stored = w.view.handoff(raised.handoff)
    assert.deepEqual([stored.proofClass, stored.surface], [proofClass, via.via])
  }
  const raised = await w.raise(await mine())
  w.made.set('presence.check', {ok: false, proofClass: 'none'})
  assert.equal((await w.answer(raised)).code, 'needs_person')
  // The owner's own card needs none, and records none.
  const own = await w.raise(await w.open())
  assert.equal((await w.answer(own, {via: {...app, proof: null}})).ok, true)
  assert.equal(w.view.handoff(own.handoff).proofClass, 'none')
})

test('a changed revision, draft or chat row replaces the card', async () => {
  const w = await world()
  const next = () => {
    const card = w.cardOf({title: 'A new card'})
    return {card, digest: identity.sha(card), pinned: [], candidates: [], decline: null, expires: w.clock.now() + limits.cardMs}
  }
  async function replaced(change, extra) {
    const held = await w.open({chat: w.ports.newId('chat_')})
    const raised = await w.raise(held, typeof extra === 'function' ? await extra(held) : extra)
    assert.equal(w.handoffs.stale(w.view, raised.handoff), false)
    await change(held, raised)
    assert.equal(w.handoffs.stale(w.view, raised.handoff), true)
    const made = w.handoffs.replace(w.view, raised.handoff, next())
    await w.write(held.requester, made)
    assert.notEqual(made.handoff, raised.handoff)
    assert.equal(w.view.handoff(raised.handoff).state, 'replaced')
    const fresh = w.view.handoff(made.handoff)
    assert.deepEqual([fresh.state, fresh.class, fresh.run, fresh.operation, fresh.digest],
      ['open', 'approval', held.run, held.operation, next().digest])
    assert.equal((await w.answer(raised)).code, 'card_changed')
  }
  await w.write(appOwner, {changes: [noteRow('note_9', 1)]})
  await replaced(() => w.write(appOwner, {changes: [noteRow('note_9', 2)]}),
    {pinned: [{kind: 'note', id: 'note_9', revision: 1, sha: identity.sha({})}, {kind: 'route', id: 'r', revision: 'r1', sha: null}]})
  let draft
  await replaced(held => w.write(appOwner, {entries: [{type: 'draft.closed', run: held.run, draft, how: 'saved'}]}),
    async held => { const pin = await w.draftPin(held); draft = pin.draft; return {pinned: [pin.pinned[1]]} })
  await replaced(held => w.open({chat: held.chat}))
  await replaced(held => w.write(appOwner, {entries: [{type: 'steered', run: held.run, text: w.ports.newId('text_'), applied: 'next'}]}))
  await replaced(held => w.write(appOwner, {changes: [{table: 'chats', id: held.chat, value: {...noteRow('x', 1).value,
    kind: 'chat', id: held.chat, body: {rows: [{author: {kind: 'owner', id: account, label: 'none'}, text: 'A new row.', at: w.clock.now()}]}}}]}))
  // A row where none was pinned is the case above. A pinned row moves with its revision.
  const chat = w.ports.newId('chat_')
  const chatRow = revision => ({table: 'chats', id: chat, value: {...noteRow(chat, revision).value, kind: 'chat', body: {rows: []}}})
  await w.write(appOwner, {changes: [chatRow(1)]})
  const raised = await w.raise(await w.open({chat}), {pinned: [{kind: 'chat', id: chat, revision: 1, sha: identity.sha({rows: []})}]})
  assert.equal(w.handoffs.stale(w.view, raised.handoff), false)
  await w.write(appOwner, {changes: [chatRow(2)]})
  assert.equal(w.handoffs.stale(w.view, raised.handoff), true)
  // A run without a chat moves with a later steer of its own. The journal opens none such, so the view says so here.
  const bare = await w.raise(await w.open())
  const chatless = {...w.view, run: id => ({...w.view.run(id), chat: null})}
  assert.equal(w.handoffs.stale(chatless, bare.handoff), false)
  await w.write(appOwner, {entries: [{type: 'steered', run: bare.given.run, text: w.ports.newId('text_'), applied: 'next'}]})
  assert.equal(w.handoffs.stale(chatless, bare.handoff), true)
})

test("a draft's own card stays when its note or its chat moves", async () => {
  const w = await world()
  const held = await w.open({action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  const raised = await w.raise(held, w.draftCard(held, pin))
  await w.clock.advance(5)
  await w.write(appOwner, {changes: [noteRow('note_1', 2)]})
  await w.open({chat: held.chat})
  assert.equal(w.handoffs.stale(w.view, raised.handoff), false)
  const kept = w.handoffs.replace(w.view, raised.handoff, {card: w.cardOf({title: 'Other'}), digest: 'other', pinned: [],
    candidates: [], decline: null, expires: 1})
  assert.deepEqual(kept, {handoff: raised.handoff, entries: [], changes: []})
  // A provider's prompt and the card of a person's step are never replaced either.
  for (const extra of [{class: 'provider-prompt', control: 'press'}, {class: 'question', control: 'answer'}]) {
    const other = await w.open()
    const card = await w.raise(other, extra)
    await w.clock.advance(5)
    await w.open({chat: other.chat})
    assert.equal(w.handoffs.stale(w.view, card.handoff), false)
  }
})

test('an answer counts once and a repeat returns it', async () => {
  const w = await world()
  const raised = await w.raise(await w.open())
  const first = await w.answer(raised)
  assert.deepEqual([first.ok, first.first, first.entries.length], [true, true, 1])
  for (const [requester, via, decision] of [[appOwner, app, 'approve'], [webOwner, portal, 'approve'], [webOwner, portal, 'decline']]) {
    const again = await w.answer(raised, {requester, via, decision})
    assert.deepEqual(again, {ok: true, handoff: raised.handoff, first: false, entries: [], changes: []})
  }
  const stored = w.view.handoff(raised.handoff)
  assert.deepEqual([stored.decision, stored.surface, stored.by], ['approve', 'app', ref(appOwner)])
  assert.equal((await w.answer(raised, {digest: 'sha256:other'})).code, 'card_changed')
  assert.equal((await w.answer(raised, {requester: agent(), via: channel('local')})).code, 'not_found')
})

test('an expired and a stale card each say so', async () => {
  const w = await world()
  const stale = await w.raise(await w.open())
  assert.equal((await w.answer(stale, {digest: 'sha256:other'})).code, 'card_changed')
  await w.write(appOwner, w.handoffs.withdraw(w.view, stale.handoff, 'replaced'))
  assert.equal((await w.answer(stale)).code, 'card_changed')
  const late = await w.raise(await w.open())
  await w.clock.advance(limits.cardMs + 1)
  assert.equal((await w.answer(late)).code, 'expired')
  await w.write(appOwner, w.handoffs.expire(w.view))
  assert.equal(w.view.handoff(late.handoff).state, 'expired')
  assert.equal((await w.answer(late)).code, 'expired')
  assert.equal((await w.answer(late, {handoff: 'hand_none'})).code, 'not_found')
})

test('only the engine sets the class', async () => {
  const w = await world()
  const raised = await w.raise(await w.open(), {class: 'provider-prompt', prompt: 'p1'})
  const stored = w.view.handoff(raised.handoff)
  assert.deepEqual([stored.class, stored.prompt], ['provider-prompt', 'p1'])
  assert.equal(w.handoffs.raise(w.view, w.spec(await w.open(), {class: 'owner-says-fine'})).code, 'invalid_input')
  // An ambiguity without candidates of the engine's own is a question for the owner.
  const bare = await w.raise(await w.open(), {class: 'ambiguity', control: 'choose', answerers: 'asker'})
  assert.deepEqual([w.view.handoff(bare.handoff).class, w.view.handoff(bare.handoff).answerers], ['question', 'owner'])
})

const candidate = id => ({kind: 'note', author: {kind: 'owner', id: account, label: 'none'}, at: 1, value: {title: id},
  source: {kind: 'note', id, revision: 1, sha: identity.sha({})}, restrictedTo: 'none', partial: false, omitted: 0, sources: []})
const ambiguity = {class: 'ambiguity', reason: 'ambiguous', control: 'choose', answerers: 'asker',
  candidates: [candidate('note_a'), candidate('note_b')]}

test('a connection may choose only among its own candidates', async () => {
  const w = await world()
  const raised = await w.raise(await w.open({requester: agent(), action: 'notes.read'}), ambiguity)
  const pick = extra => w.answer(raised, {requester: agent(), via: channel('local'), decision: 'choose', choice: 'note_a', ...extra})
  assert.deepEqual([(await pick({choice: 'note_z'})).code, (await pick({choice: null})).code], ['invalid_input', 'invalid_input'])
  assert.equal((await pick({requester: agent('conn_2')})).code, 'not_found')
  assert.equal((await pick({requester: agent('conn_2'), digest: 'x'})).code, 'not_found')
  assert.equal((await pick({decision: 'decline'})).code, 'needs_person')
  const other = await w.raise(await w.open({requester: agent()}))
  assert.equal((await w.answer(other, {requester: agent(), via: channel('local'), decision: 'approve'})).code, 'needs_person')
  assert.equal((await pick()).first, true)
  assert.equal(w.view.handoff(raised.handoff).choice, 'note_a')
})

test("a connection's own choice needs no proof of presence", async () => {
  const w = await world()
  const raised = await w.raise(await w.open({requester: agent(), action: 'notes.read'}), ambiguity)
  const result = await w.answer(raised, {requester: agent(), via: channel('paired'), decision: 'choose', choice: 'note_b'})
  assert.equal(result.ok, true)
  assert.equal(w.made.calls('presence.check').length, 0)
  const stored = w.view.handoff(raised.handoff)
  assert.deepEqual([stored.proofClass, stored.surface, stored.by.kind], ['none', 'paired', 'connection'])
  // The owner choosing on the same kind of card does show presence.
  const second = await w.raise(await w.open({requester: agent()}), ambiguity)
  assert.equal((await w.answer(second, {via: {...app, proof: null}, decision: 'choose', choice: 'note_a'})).code, 'needs_person')
})

test('cards last as long as the plan says', async () => {
  const w = await world()
  const day = 86400000
  const usual = await w.raise(await w.open(), {expires: w.clock.now() + limits.cardMs})
  const device = await w.raise(await w.open(), {expires: w.clock.now() + limits.deviceCardMs})
  const held = await w.open({action: 'notes.draft.change'})
  const draft = await w.raise(held, w.draftCard(held, await w.draftPin(held)))
  assert.deepEqual([limits.cardMs, limits.deviceCardMs, limits.drafts.days], [day, 900000, 7])
  const states = () => [usual, device, draft].map(raised => w.view.handoff(raised.handoff).state)
  const at = async ms => { await w.clock.advance(ms); await w.write(appOwner, w.handoffs.expire(w.view)) }
  await at(limits.deviceCardMs)
  assert.deepEqual(states(), ['open', 'open', 'open'])
  await at(1)
  assert.deepEqual(states(), ['open', 'expired', 'open'])
  await at(day - limits.deviceCardMs)
  assert.deepEqual(states(), ['expired', 'expired', 'open'])
  await at(6 * day)
  assert.deepEqual(states(), ['expired', 'expired', 'expired'])
})

test('Save needs no proof of presence when the owner asked to review', async () => {
  const w = await world()
  const held = await w.open({action: 'notes.draft.change'})
  const raised = await w.raise(held, w.draftCard(held, await w.draftPin(held)))
  assert.equal((await w.answer(raised, {decision: 'approve', via: {...app, proof: null}})).code, 'invalid_input')
  assert.equal((await w.answer(raised, {decision: 'save', via: {...app, proof: null}})).first, true)
  assert.equal(w.view.handoff(raised.handoff).proofClass, 'none')
  assert.equal(w.made.calls('presence.check').length, 0)
})

test('sealed text can be dropped after the answer', async () => {
  const w = await world()
  const raised = await w.raise(await w.open(), {class: 'question', control: 'answer'})
  assert.equal((await w.answer(raised, {decision: 'answer', text: ''})).code, 'invalid_input')
  assert.equal((await w.answer(raised, {decision: 'answer', text: 'Use the second one.'})).ok, true)
  const stored = w.view.handoff(raised.handoff)
  assert.equal(w.view.text(stored.text).text, 'Use the second one.')
  assert.ok(!JSON.stringify(w.journal.after(raised.given.run, 0)).includes('second one'))
  const dropped = [stored.text, stored.card].map(id => ({table: 'texts', id, value: {...w.view.text(id), text: null}}))
  await w.write(appOwner, {changes: dropped})
  const after = w.view.handoff(raised.handoff)
  assert.deepEqual([after.decision, after.by, after.answeredAt, after.digest],
    ['answer', ref(appOwner), w.clock.now(), raised.given.digest])
  assert.equal((await w.answer(raised, {decision: 'answer', text: 'Again.'})).first, false)
})

test('with no open handoff the run shows blocked with a recheck', async () => {
  const w = await world()
  const held = await w.open()
  const raised = await w.raise(held)
  assert.equal(contract.resultOf(w.view, held.operation).waiting.handoff, raised.handoff)
  await w.clock.advance(limits.cardMs + 1)
  const gone = w.handoffs.expire(w.view)
  assert.deepEqual(gone.runs, [held.run])
  await w.write(appOwner, gone)
  await w.move(gone.runs[0], 'blocked', 'expired')
  assert.deepEqual(w.handoffs.waiting(w.view, appOwner), [])
  const shown = contract.resultOf(w.view, held.operation)
  assert.deepEqual([shown.state, shown.waiting, shown.problem, shown.next.who], ['blocked', null, 'expired', 'agent'])
})

test('the real part has the shape of its stand-in (sameShape)', async () => {
  const w = await world()
  assert.deepEqual(sameShape(w.handoffs, 'handoffs'), [])
})

test('a draft has one card, and a save by its agent waits on it', async () => {
  const w = await world()
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  const raised = await w.raise(held, w.draftCard(held, pin))
  const second = w.handoffs.raise(w.view, w.spec(held, w.draftCard(held, pin)))
  assert.deepEqual(second, {ok: true, handoff: raised.handoff, entries: [], changes: []})
  const save = await w.open({requester: agent(), action: 'notes.save', target: {kind: 'draft', id: pin.draft, revision: null}})
  await w.move(save.run, 'waiting')
  const again = w.handoffs.raise(w.view, w.spec(save, w.draftCard(save, pin)))
  assert.deepEqual([again.handoff, again.entries], [raised.handoff, []])
  assert.deepEqual(w.view.waiting({}).map(record => record.id), [raised.handoff])
  assert.deepEqual(w.handoffs.waiting(w.view, agent()).map(record => record.id), [raised.handoff])
  assert.deepEqual(w.handoffs.waiting(w.view, agent('conn_2')), [])
  assert.deepEqual(w.handoffs.waiting(w.view, webOwner).map(record => record.id), [raised.handoff])
})

test("a pause closes a connection's cards and leaves its draft's card", async () => {
  const w = await world()
  const call = await w.open({requester: agent()})
  const card = await w.raise(call)
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const draft = await w.raise(held, w.draftCard(held, await w.draftPin(held)))
  const other = await w.raise(await w.open({requester: agent('conn_2')}))
  const closed = w.handoffs.closeOf(w.view, 'conn_1')
  assert.deepEqual(closed.runs, [call.run])
  await w.write(agent(), closed)
  assert.deepEqual([card, draft, other].map(raised => w.view.handoff(raised.handoff).state), ['withdrawn', 'open', 'open'])
})

test('a discard closes the draft and counts as one decline', async () => {
  const w = await world()
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const raised = await w.raise(held, {...w.draftCard(held, await w.draftPin(held)), decline: 'decline-digest'})
  const result = await w.answer(raised, {decision: 'discard'})
  // The part records the answer alone. Its caller adds the decline and closes the draft (Contract O).
  assert.deepEqual(result.entries.map(entry => [entry.type, entry.decision]), [['handoff.answered', 'discard']])
  const counted = w.operations.declined(w.view, raised.handoff)
  assert.deepEqual(counted.entries.map(entry => [entry.type, entry.decline]), [['declined', 'decline-digest']])
  assert.equal((await w.answer(raised, {decision: 'save'})).first, false)
  assert.equal(w.view.handoff(raised.handoff).decision, 'discard')
})

test('a decline of all cards leaves the drafts', async () => {
  const w = await world()
  const cards = [await w.raise(await w.open({requester: agent()})), await w.raise(await w.open({requester: agent()}))]
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  const draft = await w.raise(held, w.draftCard(held, pin))
  // Decline-all is the owner's decline on each card that the pause of the connection would close.
  for (const {id, class: kind} of w.handoffs.waiting(w.view, appOwner))
    if (kind !== 'save') assert.equal((await w.answer(cards.find(card => card.handoff === id), {decision: 'decline'})).ok, true)
  assert.deepEqual(w.handoffs.waiting(w.view, appOwner).map(record => record.id), [draft.handoff])
  assert.equal(w.view.draft(pin.draft).closed, null)
  assert.deepEqual(w.handoffs.closeOf(w.view, 'conn_1'), {entries: [], runs: []})
})

test('a card with a file is not pressed before the surface names the file as shown', async () => {
  const w = await world()
  const files = [{name: 'text.txt', bytes: 3000, sha: 'sha256:a'}, {name: 'more.txt', bytes: 10, sha: 'sha256:b'}]
  for (const [extra, decision, more] of [[{}, 'approve', {}],
    [{class: 'save', control: 'save-discard'}, 'save', {}], [ambiguity, 'choose', {choice: 'note_a'}]]) {
    const held = await w.open()
    const raised = await w.raise(held, {...extra, card: w.cardOf({files})})
    for (const shown of [[], ['sha256:a'], null]) {
      const result = await w.answer(raised, {decision, shown, ...more})
      assert.deepEqual([result.code, result.entries], ['card_changed', []])
    }
    assert.equal(w.view.handoff(raised.handoff).state, 'open')
    assert.equal((await w.answer(raised, {decision, shown: ['sha256:b', 'sha256:a'], ...more})).ok, true)
  }
  // A decline and a discard need no more.
  const raised = await w.raise(await w.open(), {card: w.cardOf({files})})
  assert.equal((await w.answer(raised, {decision: 'decline', shown: []})).ok, true)
})

test('a stop closes the open card', async () => {
  const w = await world()
  const raised = await w.raise(await w.open())
  const closed = w.handoffs.withdraw(w.view, raised.handoff, 'stopped')
  assert.deepEqual(closed.entries.map(entry => [entry.type, entry.how, entry.run]),
    [['handoff.closed', 'stopped', raised.given.run]])
  await w.write(appOwner, closed)
  assert.equal(w.view.handoff(raised.handoff).state, 'withdrawn')
  assert.equal((await w.answer(raised)).code, 'card_changed')
  assert.deepEqual(w.handoffs.withdraw(w.view, raised.handoff, 'stopped'), {entries: []})
})

test("a provider's prompt is left to its driver when it expires", async () => {
  const w = await world()
  const prompt = await w.raise(await w.open(), {class: 'provider-prompt', expires: w.clock.now() + 10,
    prompt: 'p1'})
  await w.clock.advance(limits.cardMs)
  assert.deepEqual(w.handoffs.expire(w.view), {entries: [], runs: []})
  assert.equal(w.view.handoff(prompt.handoff).state, 'open')
})

test("a draft's card that expires names the saves that wait on it", async () => {
  const w = await world()
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  await w.raise(held, w.draftCard(held, pin))
  // A connection's draft run has ended. Its notes_save waits on the card.
  await w.move(held.run, 'running')
  await w.move(held.run, 'done')
  const save = await w.open({requester: agent(), action: 'notes.save', target: {kind: 'draft', id: pin.draft, revision: null}})
  await w.move(save.run, 'waiting')
  await w.clock.advance(limits.drafts.days * 86400000 + 1)
  assert.deepEqual(w.handoffs.expire(w.view).runs, [save.run])
})

test("a save that a refusal left blocked counts as waiting on the draft's card", async () => {
  const w = await world()
  const held = await w.open({requester: agent(), action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  const card = await w.raise(held, w.draftCard(held, pin))
  await w.move(held.run, 'running')
  await w.move(held.run, 'done')
  const save = await w.open({requester: agent(), action: 'notes.save', target: {kind: 'draft', id: pin.draft, revision: null}})
  await w.move(save.run, 'blocked', 'stale_revision')
  // The save raises no second card: the draft's card is still the one to answer.
  assert.equal(w.handoffs.raise(w.view, w.spec(save, w.draftCard(save, pin))).handoff, card.handoff)
  assert.equal(w.view.handoff(card.handoff).state, 'open')
  // The owner's own Save step, left blocked, counts too.
  const own = await w.open({action: 'notes.save'})
  const ownPin = await w.draftPin(own, 'note_2')
  await w.raise(own, {...w.draftCard(own, ownPin), target: {kind: 'note', id: 'note_2', revision: 1}})
  await w.move(own.run, 'blocked', 'stale_revision')
  await w.clock.advance(limits.drafts.days * 86400000 + 1)
  // An expiry closes both cards and writes no state for a blocked save, so no run is named.
  const gone = w.handoffs.expire(w.view)
  assert.deepEqual(gone.entries.map(entry => entry.how), ['expired', 'expired'])
  assert.deepEqual(gone.runs, [])
})

test("a draft's card that expires leaves its run to another open card", async () => {
  const w = await world()
  const day = 86400000
  // One run holds the draft's card and a second card that is still open when the draft's time is over.
  async function both(expires) {
    const held = await w.open({action: 'notes.draft.change'})
    const pin = await w.draftPin(held)
    await w.raise(held, w.draftCard(held, pin))
    await w.raise(held, {expires: w.clock.now() + expires})
    return held
  }
  await both(8 * day)
  const together = await both(7 * day)
  await w.clock.advance(7 * day + 1)
  assert.deepEqual(w.handoffs.expire(w.view).runs, [together.run])
})

test("a pin of another chat does not stand for the run's own chat", async () => {
  const w = await world()
  const own = w.ports.newId('chat_'), other = w.ports.newId('chat_')
  const chatRow = id => ({table: 'chats', id, value: {...noteRow(id, 1).value, kind: 'chat', body: {rows: []}}})
  await w.write(appOwner, {changes: [chatRow(other)]})
  const raised = await w.raise(await w.open({chat: own}),
    {pinned: [{kind: 'chat', id: other, revision: 1, sha: identity.sha({rows: []})}]})
  assert.equal(w.handoffs.stale(w.view, raised.handoff), false)
  await w.write(appOwner, {changes: [chatRow(own)]})
  assert.equal(w.handoffs.stale(w.view, raised.handoff), true)
})

test("a run that another open card holds is not named, also when it has a save on the expiring draft", async () => {
  const w = await world()
  const held = await w.open({action: 'notes.draft.change'})
  const pin = await w.draftPin(held)
  await w.raise(held, w.draftCard(held, pin))
  // The same run holds its own save on that draft, and a second card that outlasts the draft's.
  const operation = w.ports.newId('op_'), input = w.ports.newId('text_')
  await w.write(appOwner, {entries: [{type: 'operation.reserved', run: held.run, step: 1, operation, action: 'notes.save',
    version: 1, target: {kind: 'draft', id: pin.draft, revision: null}, digest: identity.sha({operation}), input, chat: null,
    origin: 'none', keySha: null, minted: false, separateFrom: null, deadline: null, base: null, commit: null,
    admission: w.view.operation(held.operation).admission}], changes: [textRow(input, '{}')]})
  assert.deepEqual(w.view.saves(pin.draft).map(save => save.run), [held.run])
  await w.raise(held, {expires: w.clock.now() + 8 * 86400000})
  await w.clock.advance(7 * 86400000 + 1)
  const gone = w.handoffs.expire(w.view)
  assert.deepEqual([gone.entries.length, gone.runs], [1, []])
})

test('presence hears the handoff, the digest and the decision that are answered', async () => {
  const w = await world()
  for (const decision of ['approve', 'decline']) {
    const raised = await w.raise(await w.open({requester: agent()}))
    const before = w.made.calls('presence.check').length
    assert.equal((await w.answer(raised, {decision})).ok, true)
    const asked = w.made.calls('presence.check').slice(before)
    assert.equal(asked.length, 1)
    assert.deepEqual(asked[0], [app, {handoff: raised.handoff, digest: raised.given.digest, decision}])
  }
})

test('a port that says no for another card refuses the answer with needs_person and the card stays open', async () => {
  let proven = null
  const w = await world({presence: {check: (channel, asked) =>
    asked?.handoff === proven ? {ok: true, proofClass: 'os-prompt'} : {ok: false, proofClass: 'none'}}})
  const mine = await w.raise(await w.open({requester: agent()}))
  const other = await w.raise(await w.open({requester: agent()}))
  proven = other.handoff
  const result = await w.answer(mine)
  assert.deepEqual([result.ok, result.code, result.entries], [false, 'needs_person', []])
  assert.equal(w.view.handoff(mine.handoff).state, 'open')
  assert.equal((await w.answer(other)).ok, true)
})

test('a repeat of an answered card does not ask presence', async () => {
  const w = await world()
  const raised = await w.raise(await w.open({requester: agent()}))
  await w.answer(raised)
  const before = w.made.calls('presence.check').length
  assert.equal((await w.answer(raised)).first, false)
  assert.equal(w.made.calls('presence.check').length, before)
})
