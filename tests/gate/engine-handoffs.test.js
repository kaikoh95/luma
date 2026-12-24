import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createAccess} from '../../hub/connections.js'
import {actor, moves, requester} from '../../hub/engine-contract.js'
import {createHandoffs} from '../../hub/engine-handoffs.js'
import {newId} from '../../hub/engine-identity.js'
import {openJournal} from '../../hub/engine-journal.js'
import {clock, random} from '../support/clock.js'
import {head, item, reserved, runOpened, stateEntry} from '../support/journal-entries.js'
import {createStore} from '../support/store.js'

const START = 1_800_000_000_000
const LATER = START + 1000
const ACCOUNT = 'a11ce000-0000-4000-8000-00000000000a'
const STRANGER = 'a11ce000-0000-4000-8000-00000000000b'
const MAC = 'a11ce000-0000-4000-8000-000000000001'
const PHONE = 'a11ce000-0000-4000-8000-000000000002'
const TABLET = 'a11ce000-0000-4000-8000-000000000003'

const who = x =>
  requester({
    kind: 'coordinator',
    id: MAC,
    account: {id: ACCOUNT, standing: 'owner'},
    constellation: 'constellation_1',
    workspace: 'ws-1',
    machine: MAC,
    grant: 'none',
    origin: 'none',
    author: {kind: 'owner', id: ACCOUNT, label: 'none'},
    ...x
  })
const owner = who()
const web = who({kind: 'web', id: 'session_1'})
const stranger = who({account: {id: STRANGER, standing: 'owner'}})
const phone = who({kind: 'device', id: PHONE, machine: PHONE})
const tablet = who({kind: 'device', id: TABLET, machine: TABLET})
const connected = id => ({grant: 1, origin: {connection: id, grant: 1}})
const agent = who({kind: 'connection', id: 'conn_a', ...connected('conn_a')})
const otherAgent = who({kind: 'connection', id: 'conn_b', ...connected('conn_b')})

const app = {via: 'app'}
const pressed = {via: 'app', proof: 'os-prompt'}
const portal = {via: 'portal', proof: 'passport-session'}
const local = {via: 'local'}

const found = ids => ids.map(id => ({kind: 'note', source: {id}, value: {title: id}}))

// The real journal and access, and a scripted port of presence. open() admits one operation in a run of its own
// and raises its card, as the engine does.
function setup() {
  const now = clock({at: START})
  const journal = openJournal({store: createStore(), clock: now, moves, versions: [1]})
  const presence = {
    asked: [],
    ok: true,
    check(channel, about) {
      presence.asked.push(about)
      return {ok: presence.ok, proofClass: channel.proof}
    }
  }
  const bytes = random('handoffs')
  const handoffs = createHandoffs({
    clock: now,
    access: createAccess({clock: now, registry: null, authority: null, bridge: null}),
    presence,
    newId: prefix => newId(prefix, bytes)
  })
  const view = journal.view
  const place = by => ({epoch: 1, workspace: 'ws-1', account: by.account.id, requester: actor(by)})
  const append = (entries, changes = []) => journal.transact(() => ({entries, changes}))
  const keep = (made, by) =>
    append(
      made.entries.map(entry => head(entry, place(by))),
      made.changes
    )

  let count = 0
  async function operation({
    by = owner,
    runBy = by,
    run,
    action = 'tasks.run',
    target,
    chat = 'chat_' + (count + 1)
  } = {}) {
    const n = ++count
    const id = {run: run ?? 'run_' + n, operation: 'op_' + n, chat}
    const at = {run: id.run, operation: id.operation}
    const entries = run ? [] : [runOpened({...place(runBy), ...at, chat})]
    entries.push(reserved({...place(by), ...at, action, ...(target ? {target} : {})}))
    await append(entries)
    return id
  }

  const card = x => ({
    class: 'approval',
    step: null,
    reason: null,
    target: {kind: 'machine', id: MAC, revision: null},
    digest: 'digest-1',
    card: {title: 'Card', files: [], choices: []},
    pinned: [],
    decline: null,
    prompt: null,
    expires: LATER,
    control: 'press',
    candidates: null,
    private: false,
    answerers: 'owner',
    ...x
  })

  async function raise(id, x, by = owner) {
    const made = handoffs.raise(view, card({...x, run: id.run, operation: id.operation}))
    assert.equal(made.ok, true)
    await keep(made, by)
    return made
  }

  async function open(x, options) {
    const id = await operation(options)
    const made = await raise(id, x, options?.by)
    return {...id, handoff: made.handoff}
  }

  const answering = (handoff, x) => ({
    handoff,
    digest: 'digest-1',
    decision: 'approve',
    requester: owner,
    channel: app,
    ...x
  })
  // What the answer says, with nothing written.
  const answer = (handoff, x) => handoffs.answer(view, answering(handoff, x))
  // The same answer with its entries appended, as the engine does it.
  async function answerAndKeep(handoff, x) {
    const made = answer(handoff, x)
    if (made.ok) await keep(made, answering(handoff, x).requester)
    return made
  }

  const move = async (run, ...states) => {
    let from = 'running'
    for (const to of states) {
      await append([stateEntry('run', from, to, {...place(owner), run})])
      from = to
    }
  }
  const state = id => view.handoff(id).state
  const waiting = () => view.waiting({}).map(record => record.id)

  return {
    now,
    view,
    handoffs,
    presence,
    append,
    keep,
    place,
    operation,
    raise,
    open,
    answer,
    answerAndKeep,
    move,
    state,
    waiting
  }
}

const save = {
  class: 'save',
  control: 'save-discard',
  pinned: [{kind: 'draft', id: 'draft_1', revision: null, sha: 'p1'}]
}
const ambiguity = {class: 'ambiguity', control: 'choose', answerers: 'asker', candidates: found(['note-a', 'note-b'])}
const question = {class: 'question', control: 'answer', prompt: 'Which colour?'}
const promptCard = {class: 'provider-prompt', control: 'choose'}
const refused = code => ({ok: false, code, at: null, entries: []})
const field = at => ({ok: false, code: 'invalid_input', at, entries: []})

test('a card of a class that the engine does not know is refused', async () => {
  const w = setup()
  const id = await w.operation()
  assert.deepEqual(w.handoffs.raise(w.view, {...id, class: 'confirm'}), field('class'))
})

test('a draft has one open card, and raising it again gives that card back', async () => {
  const w = setup()
  const first = await w.open(save)
  const again = w.handoffs.raise(w.view, {...save, run: first.run, operation: first.operation})
  assert.deepEqual(again, {ok: true, handoff: first.handoff, entries: [], changes: []})
  assert.deepEqual(w.waiting(), [first.handoff])
})

test('a choice without candidates becomes a question that the owner answers', async () => {
  const w = setup()
  const {handoff} = await w.open({...ambiguity, candidates: []})
  const record = w.view.handoff(handoff)
  assert.deepEqual([record.class, record.answerers, record.candidates], ['question', 'owner', null])
})

test('the owner answers a card only in the app or the portal, each over its own channel', async () => {
  const w = setup()
  const {handoff} = await w.open()
  assert.equal(w.answer(handoff).first, true)
  assert.equal(w.answer(handoff, {requester: web, channel: portal}).first, true)
  assert.deepEqual(w.answer(handoff, {channel: portal}), refused('needs_person'))
  assert.deepEqual(w.answer(handoff, {requester: web, channel: pressed}), refused('needs_person'))
})

test('the owner of another account cannot answer a card, in the app either', async () => {
  const w = setup()
  const {handoff} = await w.open()
  assert.deepEqual(w.answer(handoff, {requester: stranger, channel: pressed}), refused('needs_person'))
})

test("no answer to an owner's card counts at an agent's door, whatever proof came with it", async () => {
  const w = setup()
  const {handoff} = await w.open()
  for (const via of ['local', 'paired', 'hosted', 'bridge'])
    for (const proof of ['os-prompt', 'passport-session'])
      assert.deepEqual(w.answer(handoff, {channel: {via, proof}}), refused('needs_person'), via)
  assert.deepEqual(w.presence.asked, [])
})

test('a device answers the card of a run that it asked for itself and no other card', async () => {
  const w = setup()
  const mine = await w.open({}, {by: phone})
  const owners = await w.open()
  const device = {requester: phone, channel: {via: 'device'}}
  assert.equal(w.answer(mine.handoff, device).first, true)
  assert.deepEqual(w.answer(mine.handoff, {...device, requester: tablet}), refused('needs_person'))
  assert.deepEqual(w.answer(owners.handoff, device), refused('needs_person'))
})

test('a device cannot answer a card with a connection behind it', async () => {
  const w = setup()
  const behind = who({kind: 'device', id: PHONE, machine: PHONE, ...connected('conn_a')})
  const askedByAgent = await w.open({}, {by: agent, runBy: phone})
  const ranByAgent = await w.open({}, {by: phone, runBy: behind})
  for (const {handoff} of [askedByAgent, ranByAgent])
    assert.deepEqual(w.answer(handoff, {requester: phone, channel: {via: 'device'}}), refused('needs_person'))
})

test('a connection chooses on the question of its own query, and only among the items it was offered', async () => {
  const w = setup()
  const {handoff} = await w.open(ambiguity, {by: agent})
  const choose = choice => w.answer(handoff, {requester: agent, channel: local, decision: 'choose', choice})
  const chosen = choose('note-b')
  assert.equal(chosen.first, true)
  assert.equal(chosen.entries[0].choice, 'note-b')
  assert.deepEqual(choose('note-z'), field('choice'))
})

test('a choice that the card does not list is refused, whoever makes it', async () => {
  const w = setup()
  const query = await w.open(ambiguity, {by: agent})
  const asked = await w.open({control: 'choose', card: {files: [], choices: [{id: 'yes', label: 'Yes'}]}})
  const choose = {decision: 'choose', choice: 'note-z'}
  assert.deepEqual(w.answer(query.handoff, {...choose, requester: agent, channel: local}), field('choice'))
  assert.deepEqual(w.answer(query.handoff, {...choose, channel: pressed}), field('choice'))
  assert.deepEqual(w.answer(asked.handoff, choose), field('choice'))
  assert.deepEqual(w.answer(asked.handoff, {...choose, choice: undefined}), field('choice'))
  assert.equal(w.answer(asked.handoff, {...choose, choice: 'yes'}).first, true)
})

test('a connection that answers the card of another connection hears not_found', async () => {
  const w = setup()
  const {handoff} = await w.open(ambiguity, {by: agent})
  const theirs = {requester: otherAgent, channel: local, decision: 'choose', choice: 'note-a'}
  assert.deepEqual(w.answer(handoff, theirs), refused('not_found'))
})

test("a connection's card needs the proof of presence of its surface, and the answer records which", async () => {
  const w = setup()
  const {handoff} = await w.open({}, {by: agent})
  assert.deepEqual(w.answer(handoff, {channel: app}), refused('needs_person'))
  assert.deepEqual(w.answer(handoff, {channel: {via: 'app', proof: 'passport-session'}}), refused('needs_person'))
  assert.deepEqual(w.answer(handoff, {requester: web, channel: {via: 'portal'}}), refused('needs_person'))
  for (const [from, channel] of [
    [owner, pressed],
    [web, portal]
  ]) {
    const [entry] = w.answer(handoff, {requester: from, channel}).entries
    assert.deepEqual([entry.proofClass, entry.surface], [channel.proof, channel.via])
  }
})

test("a decline of a connection's card needs the proof of presence too", async () => {
  const w = setup()
  const {handoff} = await w.open({}, {by: agent})
  assert.deepEqual(w.answer(handoff, {decision: 'decline', channel: app}), refused('needs_person'))
  assert.equal(w.answer(handoff, {decision: 'decline', channel: pressed}).first, true)
  assert.equal(w.presence.asked.length, 1)
})

test('the check of presence hears which card, digest and decision it is for', async () => {
  const w = setup()
  const {handoff} = await w.open({}, {by: agent})
  w.answer(handoff, {decision: 'decline', channel: pressed})
  assert.deepEqual(w.presence.asked, [{handoff, digest: 'digest-1', decision: 'decline'}])
})

test('a failed check of presence records nothing and leaves the card open', async () => {
  const w = setup()
  const {handoff} = await w.open({}, {by: agent})
  w.presence.ok = false
  assert.deepEqual(await w.answerAndKeep(handoff, {channel: pressed}), refused('needs_person'))
  assert.equal(w.state(handoff), 'open')
})

test("the card of the owner's own work needs no proof of presence", async () => {
  const w = setup()
  const {handoff} = await w.open()
  const answered = await w.answerAndKeep(handoff, {channel: app})
  assert.equal(answered.first, true)
  assert.equal(answered.entries[0].proofClass, 'none')
  assert.deepEqual(w.presence.asked, [])
})

test("a connection's own choice needs no proof of presence", async () => {
  const w = setup()
  const {handoff} = await w.open(ambiguity, {by: agent})
  const chosen = w.answer(handoff, {requester: agent, channel: local, decision: 'choose', choice: 'note-a'})
  assert.deepEqual([chosen.entries[0].proofClass, chosen.entries[0].surface], ['none', 'local'])
  assert.deepEqual(w.presence.asked, [])
})

test('the same answer again records nothing and does not ask for presence again', async () => {
  const w = setup()
  const {handoff} = await w.open({}, {by: agent})
  await w.answerAndKeep(handoff, {channel: pressed})
  const again = w.answer(handoff, {channel: pressed})
  assert.deepEqual(again, {ok: true, handoff, first: false, entries: [], changes: []})
  assert.equal(w.presence.asked.length, 1)
})

test('a different answer after the first one changes nothing', async () => {
  const w = setup()
  const {handoff} = await w.open()
  await w.answerAndKeep(handoff)
  const before = w.view.handoff(handoff)
  const after = await w.answerAndKeep(handoff, {decision: 'decline', requester: web, channel: portal})
  assert.deepEqual(after, {ok: true, handoff, first: false, entries: [], changes: []})
  assert.deepEqual(w.view.handoff(handoff), before)
  assert.equal(before.decision, 'approve')
})

test('an expired, a withdrawn or a replaced card records no answer, and neither does an older digest', async () => {
  const w = setup()
  const late = await w.open()
  const gone = await w.open({expires: LATER + 60_000})
  const old = await w.open({expires: LATER + 60_000})
  const stands = await w.open({expires: LATER + 60_000})
  await w.keep({...w.handoffs.withdraw(w.view, gone.handoff, 'withdrawn'), changes: []}, owner)
  await w.keep(w.handoffs.replace(w.view, old.handoff, {digest: 'digest-2'}), owner)
  await w.now.advance(1001)
  // Past its time but not yet closed, and then closed.
  assert.deepEqual(w.answer(late.handoff), refused('expired'))
  await w.keep({entries: w.handoffs.expire(w.view).entries, changes: []}, owner)
  assert.equal(w.state(late.handoff), 'expired')
  assert.deepEqual(w.answer(late.handoff), refused('expired'))
  assert.deepEqual(w.answer(gone.handoff), refused('card_changed'))
  assert.deepEqual(w.answer(old.handoff), refused('card_changed'))
  assert.deepEqual(w.answer(stands.handoff, {digest: 'digest-0'}), refused('card_changed'))
  assert.equal(w.answer(stands.handoff).first, true)
})

test('a card with long text is not approved before the surface has shown every file of it', async () => {
  const w = setup()
  const files = [{sha: 'sha-1'}, {sha: 'sha-2'}]
  const {handoff} = await w.open({card: {files, choices: []}})
  assert.deepEqual(w.answer(handoff), refused('card_changed'))
  assert.deepEqual(w.answer(handoff, {shown: ['sha-1']}), refused('card_changed'))
  assert.equal(w.answer(handoff, {shown: ['sha-2', 'sha-1']}).first, true)
})

test('a decline needs no file to have been shown', async () => {
  const w = setup()
  const {handoff} = await w.open({card: {files: [{sha: 'sha-1'}], choices: []}})
  assert.equal(w.answer(handoff, {decision: 'decline'}).first, true)
})

test('a decision that the card does not offer is refused', async () => {
  const w = setup()
  const press = await w.open()
  const draft = await w.open(save)
  for (const decision of ['save', 'choose', 'answer'])
    assert.deepEqual(w.answer(press.handoff, {decision}), field('decision'), decision)
  for (const decision of ['approve', 'decline'])
    assert.deepEqual(w.answer(draft.handoff, {decision}), field('decision'), decision)
})

test('a typed answer stands in a text of its own, so that it can be dropped later', async () => {
  const w = setup()
  const {handoff} = await w.open(question)
  const answered = await w.answerAndKeep(handoff, {decision: 'answer', text: 'Deep blue'})
  const [entry] = answered.entries
  assert.equal(JSON.stringify(entry).includes('Deep blue'), false)
  assert.equal(w.view.text(entry.text).text, 'Deep blue')
  assert.equal(w.view.handoff(handoff).text, entry.text)
})

test('an empty typed answer is refused', async () => {
  const w = setup()
  const {handoff} = await w.open(question)
  for (const text of ['', undefined]) assert.deepEqual(w.answer(handoff, {decision: 'answer', text}), field('text'))
})

test('a withdrawal closes an open card and leaves an answered one as it is', async () => {
  const w = setup()
  const open = await w.open()
  const answered = await w.open()
  await w.answerAndKeep(answered.handoff)
  assert.deepEqual(w.handoffs.withdraw(w.view, answered.handoff, 'withdrawn'), {entries: []})
  await w.keep({...w.handoffs.withdraw(w.view, open.handoff, 'withdrawn'), changes: []}, owner)
  assert.deepEqual([w.state(open.handoff), w.state(answered.handoff)], ['withdrawn', 'answered'])
})

test('an open card is closed only after its time has passed, and not at that very moment', async () => {
  const w = setup()
  const {handoff, run} = await w.open()
  await w.move(run, 'waiting')
  await w.now.advance(1000)
  assert.deepEqual(w.handoffs.expire(w.view), {entries: [], runs: []})
  await w.now.advance(1)
  const due = w.handoffs.expire(w.view)
  assert.deepEqual(
    due.entries.map(entry => [entry.type, entry.handoff, entry.how]),
    [['handoff.closed', handoff, 'expired']]
  )
  assert.deepEqual(due.runs, [run])
})

test("cards past their time are closed, but a provider's prompt is left to its driver", async () => {
  const w = setup()
  const approval = await w.open()
  const prompt = await w.open(promptCard)
  await w.now.advance(1001)
  await w.keep({entries: w.handoffs.expire(w.view).entries, changes: []}, owner)
  assert.deepEqual([w.state(approval.handoff), w.state(prompt.handoff)], ['expired', 'open'])
})

const draftTarget = {kind: 'draft', id: 'draft_1', revision: null}
const asSave = {action: 'notes.save', target: draftTarget}

test('an expired card of a draft also names the runs whose saves wait on it', async () => {
  const w = setup()
  const staged = await w.open(save)
  const first = await w.operation(asSave)
  const second = await w.operation(asSave)
  for (const {run} of [staged, first, second]) await w.move(run, 'waiting')
  await w.now.advance(1001)
  assert.deepEqual(w.handoffs.expire(w.view).runs, [staged.run, first.run, second.run])
})

test('an expired card names no run that is finished, blocked or held by another open card', async () => {
  const w = setup()
  const staged = await w.open(save)
  const finished = await w.operation(asSave)
  const blocked = await w.operation(asSave)
  const held = await w.operation(asSave)
  const plain = await w.operation(asSave)
  await w.raise(held, {expires: LATER + 60_000})
  await w.move(staged.run, 'done')
  await w.move(finished.run, 'done')
  await w.move(blocked.run, 'blocked')
  await w.move(held.run, 'waiting')
  await w.move(plain.run, 'waiting')
  await w.now.advance(1001)
  assert.deepEqual(w.handoffs.expire(w.view).runs, [plain.run])
})

test('a replaced card is closed and a new one stands with a new digest', async () => {
  const w = setup()
  const {handoff} = await w.open()
  const replaced = w.handoffs.replace(w.view, handoff, {digest: 'digest-2', card: {title: 'New', files: []}})
  await w.keep(replaced, owner)
  assert.notEqual(replaced.handoff, handoff)
  assert.equal(w.state(handoff), 'replaced')
  assert.deepEqual(w.waiting(), [replaced.handoff])
  assert.equal(w.view.handoff(replaced.handoff).digest, 'digest-2')
})

test("a provider's prompt and a person's step are never replaced, and a draft's card only when it is asked for", async () => {
  const w = setup()
  for (const fixed of [promptCard, question]) {
    const {handoff} = await w.open(fixed)
    const answer = w.handoffs.replace(w.view, handoff, {digest: 'digest-2', card: {files: []}})
    assert.deepEqual(answer, {handoff, entries: [], changes: []}, fixed.class)
  }
  // A Save over a note that moved: the new card does not take the replaced one for the standing one.
  const {handoff} = await w.open(save)
  const made = w.handoffs.replace(w.view, handoff, {digest: 'digest-2', card: {files: []}})
  assert.notEqual(made.handoff, handoff)
  assert.equal(w.handoffs.stale(w.view, handoff), false)
})

test('a pause of a connection closes its cards and leaves the cards of its drafts', async () => {
  const w = setup()
  const approval = await w.open({}, {by: agent})
  const draft = await w.open(save, {by: agent})
  const owners = await w.open()
  const theirs = await w.open({}, {by: otherAgent})
  await w.move(approval.run, 'waiting')
  const closing = w.handoffs.closeOf(w.view, 'conn_a')
  assert.deepEqual(
    closing.entries.map(entry => [entry.handoff, entry.how]),
    [[approval.handoff, 'withdrawn']]
  )
  assert.deepEqual(closing.runs, [approval.run])
  await w.keep({entries: closing.entries, changes: []}, agent)
  assert.deepEqual(w.waiting(), [draft.handoff, owners.handoff, theirs.handoff])
})

const noteRow = (id, revision) => ({table: 'notes', id, value: item(id, {revision})})
const chatRow = (id, revision) => ({table: 'chats', id, value: item(id, {kind: 'chat', revision, body: {rows: []}})})
const notePin = {kind: 'note', id: 'note-1', revision: 1, sha: 's'}

test('a card is stale once an item or a draft that it pins has changed', async () => {
  const w = setup()
  await w.append([], [noteRow('note-1', 1)])
  const staging = await w.operation()
  const place = {...w.place(owner), run: staging.run, operation: staging.operation}
  await w.append([
    head(
      {
        type: 'draft.staged',
        draft: 'draft_1',
        patchDigest: 'p1',
        expires: LATER,
        base: 1,
        target: {kind: 'note', id: 'note-2', revision: 1},
        patch: 'text_patch',
        author: {kind: 'owner', id: ACCOUNT, label: 'none'}
      },
      place
    )
  ])
  const onNote = await w.open({pinned: [notePin]})
  const onDraft = await w.open({pinned: [{kind: 'draft', id: 'draft_1', revision: null, sha: 'p1'}]})
  const stale = () => [onNote, onDraft].map(card => w.handoffs.stale(w.view, card.handoff))
  assert.deepEqual(stale(), [false, false])
  await w.append([], [noteRow('note-1', 2)])
  assert.deepEqual(stale(), [true, false])
  await w.append([head({type: 'draft.closed', draft: 'draft_1', how: 'discarded'}, place)])
  assert.deepEqual(stale(), [true, true])
})

test('a card is stale once its chat went on, or its run was steered where it has no chat', async () => {
  const w = setup()
  const {handoff} = await w.open({}, {chat: 'chat_x'})
  assert.equal(w.handoffs.stale(w.view, handoff), false)
  await w.operation({chat: 'chat_x'})
  assert.equal(w.handoffs.stale(w.view, handoff), true)

  // The engine gives every run it opens a chat, so a run without one is shown over the same journal.
  const alone = await w.open()
  const chatless = {...w.view, run: id => ({...w.view.run(id), chat: null})}
  assert.equal(w.handoffs.stale(chatless, alone.handoff), false)
  await w.append([
    head(
      {type: 'steered', text: 'text_steer', applied: true},
      {...w.place(owner), run: alone.run, operation: alone.operation}
    )
  ])
  assert.equal(w.handoffs.stale(chatless, alone.handoff), true)
})

test("a card is stale once its run's chat gets its first stored row, although the card refers to another chat", async () => {
  const w = setup()
  await w.append([], [chatRow('chat_other', 1)])
  const pinned = [{kind: 'chat', id: 'chat_other', revision: 1, sha: 's'}]
  const {handoff} = await w.open({pinned}, {chat: 'chat_x'})
  assert.equal(w.handoffs.stale(w.view, handoff), false)
  await w.append([], [chatRow('chat_x', 1)])
  assert.equal(w.handoffs.stale(w.view, handoff), true)
})

test("a draft's card is not stale when its note or its chat moves", async () => {
  const w = setup()
  await w.append([], [noteRow('note-1', 1)])
  const {handoff} = await w.open({...save, pinned: [notePin, ...save.pinned]}, {chat: 'chat_x'})
  await w.append([], [noteRow('note-1', 2), chatRow('chat_x', 1)])
  await w.operation({chat: 'chat_x'})
  assert.equal(w.handoffs.stale(w.view, handoff), false)
})

test("the owner's app and portal see the same open cards, and a connection only those of its own", async () => {
  const w = setup()
  const mine = await w.open()
  const theirs = await w.open({}, {by: agent})
  const others = await w.open({}, {by: otherAgent})
  const seen = from => w.handoffs.waiting(w.view, from).map(record => record.id)
  assert.deepEqual(seen(owner), [mine.handoff, theirs.handoff, others.handoff])
  assert.deepEqual(seen(web), seen(owner))
  assert.deepEqual(seen(agent), [theirs.handoff])
})
