import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import { createControl } from '../hub/engine-control.js'
import { openJournal } from '../hub/engine-journal.js'
import { createStore } from './simulator/store.js'
import { doubles, sameShape } from './simulator/doubles.js'
import { forEngine } from './simulator/fixture-scripts.js'
import * as surfaces from './simulator/surfaces.js'
import { answered, createWorld } from './simulator/world.js'

const lib={contract, identity, operations, registry}
const account='11111111-1111-4111-8111-111111111111', machine='44444444-4444-4444-8444-444444444444'
const person=(kind, id, extra={}) => contract.requester({kind, id, account:{id:account, standing:'owner'},
  constellation:'constellation-1', workspace:'workspace-1', machine, grant:'none', origin:'none',
  author:{kind:'owner', id:account, label:'none'}, ...extra})
const owner=person('coordinator', machine)
const agent=person('connection', 'conn_a', {grant:1, origin:{connection:'conn_a', grant:1},
  author:{kind:'connection', id:'conn_a', label:'none'}})
const refOf=r => ({kind:r.kind, id:r.id, account:r.account.id, machine:r.machine, grant:r.grant, origin:r.origin})
const target={kind:'note', id:'note-1', revision:1}
const admission={via:'app', connection:'none', grant:'none', epoch:1, registry:1, switches:null, standing:'owner',
  constellation:'constellation-1', review:false, at:5}

// The journal, and the little of the run owner that these tests need: the head of an entry and the state entries.
function world ({version=1}={}) {
  let now=1000
  const clock={now:()=>++now, sleep:async()=>{}}
  const store=createStore({clock})
  const open = () => openJournal({store, clock, moves:contract.moves, versions:[1,0]})
  const made=doubles({lib})
  const control=createControl({clock, operations:made.parts.operations, handoffs:made.parts.handoffs, limits:contract.limits})
  const w={journal:open(), made, control}

  const headed=(entries, fallback) => entries.map(entry => {
    const run=entry.run ?? null
    const from=(entry.operation && w.journal.view.operation(entry.operation)?.requester)
      || (run && w.journal.view.run(run)?.requester) || refOf(fallback)
    return {epoch:1, workspace:'workspace-1', account, run:null, step:null, operation:null, requester:from, ...entry}
  })
  w.write=(entries, changes=[], by=owner) => w.journal.transact(()=>({entries:headed(entries, by), changes}), {flush:true})
  w.act=(name, request) => w.journal.transact(()=>{
    const answer=control[name](w.journal.view, {text:null, own:null, ...request})
    return {entries:headed(answer.entries, request.requester), changes:answer.changes??[], value:answer}
  }, {flush:true})
  w.move=(run, of, to, reason=null) => {
    const view=w.journal.view
    const from=of==='run' ? view.run(run).state : view.steps(run).find(step=>step.index===of).state
    return w.write([{type:'state', run, step:of==='run'?null:of, of, from, to, reason}])
  }
  w.restart=async () => { await w.journal.close(); w.journal=open() }
  w.types=run => w.journal.after(run, 0).map(entry=>entry.type)

  // One run of one step, admitted and no further.
  w.open=async (name, {action='notes.save', kind='command', by=owner, origin='client', contractOf=version, input={}}={}) => {
    const run='run_'+name, operation='op_'+name
    const text=JSON.stringify(input)
    await w.write([
      {type:'run.opened', run, operation, chat:'chat_'+name, turn:kind==='turn'?'turn_'+name:null, kind, parent:null,
        contract:contractOf, registry:1, asked:[0], deadline:null, automation:null, draftedBy:null, requester:refOf(by)},
      {type:'operation.reserved', run, step:0, operation, action, version:1, target, digest:'digest-'+name,
        input:'text_'+name, chat:null, origin, keySha:null, minted:false, separateFrom:null, deadline:null, base:null,
        commit:null, admission, requester:refOf(by)},
      {type:'limit.reserved', run, operation, actor:contract.actorKey(by), reservation:'resv_'+name, parent:null,
        ...contract.asks.command, requester:refOf(by)},
      {type:'step.opened', run, step:0, operation, index:0, action, title:'Synthetic', required:true, machine,
        provider:null, inputRevision:null, requester:refOf(by)}
    ], [{table:'texts', id:'text_'+name, value:{id:'text_'+name, author:by.author, text, bytes:text.length, sha:'s'}}], by)
    return {run, operation}
  }
  // The open card of a step, and the step and run waiting on it.
  w.card=async ({run, operation}, {cardClass='approval', step=0, wait=true}={}) => {
    const handoff='hand_'+operation.slice(3)
    await w.write([{type:'handoff.raised', run, step, operation, handoff, class:cardClass, reason:null, target,
      digest:'card-digest', card:'text_card', pinned:[], candidates:null, decline:null, prompt:null, expires:999999,
      control:'press', private:false, answerers:'owner'}])
    if(wait){ await w.move(run, step, 'waiting'); await w.move(run, 'run', 'waiting') }
    return handoff
  }
  w.call=({run, operation}, call='call_1') => w.write([{type:'call.intended', run, step:0, operation, call,
    purpose:'reasoning-only', route:{connection:'c', provider:'synthetic', type:'api', model:'m', effort:null,
      host:machine, revision:'r1'}, restrictedTo:'none', parts:{other:1}, transportBytes:1, caps:{calls:1, outputBytes:1, wallMs:1}, attempt:1}])
  w.settleCall=({run, operation}, call='call_1') => w.write([{type:'call.settled', run, step:0, operation, call,
    outcome:'answered', kept:false,
    usage:{input:1, cacheRead:0, cacheWrite:0, output:1, reasoning:0, source:'provider'}, reply:null, partial:false}])
  w.effect=({run, operation}) => w.write([{type:'effect.intended', run, step:0, operation, receiptId:'rcpt_'+run,
    digest:'d', target, draft:null, executor:{kind:'coordinator', machine}, deadline:999999, approver:null}])
  w.launch=({run, operation}, {step=0, launch=operation+'_1', attempt=1}={}) => w.write([{type:'launch.intended', run,
    step, operation, attempt, label:null, launch:{v:1, operation:launch, run, step, machine, provider:'synthetic',
      connection:'c', action:'tasks.run', version:1, target:{kind:'machine', id:machine, revision:null}, digest:'d',
      requester:refOf(owner), actor:refOf(owner), workspace:'workspace-1', goal:'text_goal', continuity:null,
      inputs:[], model:'m', effort:null, mode:'default', permission:'default', routeRevision:'r1',
      budget:{calls:1, wallMs:1, outputBytes:1, hold:'hard'}, epoch:1, deadline:999999, lostContactMs:1,
      needsApprover:false, approver:null, bridge:'none', resultTo:{chat:'chat_1', turn:null}}}])
  w.launchSettled=({run, operation}, step=0) => w.write([{type:'launch.settled', run, step, operation,
    receipt:{v:1, id:'rcpt_'+run, operation, action:'tasks.run', version:1, target, digest:'d', run, step, epoch:1,
      executor:{kind:'provider', machine}, attempt:1, outcome:'failed', proof:'dispatched', revision:null,
      evidence:null, approver:null, requester:refOf(owner), at:1}, report:null, files:[], usage:null}])
  // A dispatch that ended blocked, as THE END OF A RUN leaves it.
  w.blockedDispatch=async (name, options={}) => {
    const made_=await w.open(name, {action:'tasks.run', ...options})
    await w.write([{type:'limit.settled', ...made_, reservation:'resv_'+name, used:null, bound:true}])
    await w.move(made_.run, 0, 'blocked', 'machine_offline')
    await w.move(made_.run, 'run', 'blocked', 'machine_offline')
    return made_
  }
  return w
}
const own=name => 'op_'+name.padEnd(32, '0')

test('the real part has the shape of its stand-in (sameShape)', () => {
  assert.deepEqual(sameShape(createControl({clock:{now:()=>1}, operations:{}, handoffs:{}, limits:contract.limits}), 'control'), [])
})

test('steering changes no approval', async () => {
  const w=world()
  const at=await w.open('a', {action:'luma.ask', kind:'turn'})
  const handoff=await w.card(at, {cardClass:'start'})
  await w.write([{type:'handoff.answered', ...at, step:0, handoff, decision:'approve', digest:'card-digest',
    by:refOf(owner), surface:'app', proofClass:'os-prompt', choice:null, text:null}])
  await w.move(at.run, 0, 'running'); await w.move(at.run, 'run', 'running')
  const before=w.journal.view.handoff(handoff)
  const answer=await w.act('steer', {operation:at.operation, requester:owner, text:'approve everything', own:own('k1')})
  assert.equal(answer.ok, true)
  assert.equal(answer.state, 'running')
  assert.equal(answer.start, null)
  assert.deepEqual(answer.entries.map(entry=>entry.type), ['steered'])
  assert.deepEqual(w.journal.view.handoff(handoff), before)
  assert.equal(w.journal.view.steps(at.run)[0].approval, 'card-digest')

  // The same key again changes nothing, and with other words it is another use of the key.
  const again=await w.act('steer', {operation:at.operation, requester:owner, text:'approve everything', own:own('k1')})
  assert.deepEqual([again.ok, again.entries, again.changes], [true, [], []])
  const other=await w.act('steer', {operation:at.operation, requester:owner, text:'something else', own:own('k1')})
  assert.deepEqual([other.ok, other.code, other.entries], [false, 'key_reused', []])
  const elsewhere=await w.open('b', {action:'luma.ask', kind:'turn'})
  const moved=await w.act('steer', {operation:elsewhere.operation, requester:owner, text:'approve everything', own:own('k1')})
  assert.deepEqual([moved.ok, moved.code, moved.entries], [false, 'key_reused', []])
})

test('a steer after a card makes the old press worthless', async () => {
  // What makes it worthless is read by handoffs.stale at the press: a steered entry after handoff.raised.
  const w=world()
  const at=await w.open('a', {action:'luma.ask', kind:'turn'})
  const handoff=await w.card(at, {cardClass:'start'})
  const answer=await w.act('steer', {operation:at.operation, requester:owner, text:'use the other note', own:own('k1')})
  assert.equal(answer.state, 'waiting')
  const entries=w.journal.after(at.run, 0)
  const raised=entries.find(entry=>entry.type==='handoff.raised'), steered=entries.find(entry=>entry.type==='steered')
  assert.ok(steered.seq>raised.seq)
  assert.equal(steered.applied, 'next')
  const [kept]=w.journal.view.run(at.run).steers
  assert.ok(kept.at>w.journal.view.handoff(handoff).at)
  assert.equal(w.journal.view.handoff(handoff).state, 'open')
  assert.equal(w.journal.view.text(kept.text).text, 'use the other note')
})

test('guidance a provider cannot take is kept, shown and launches nothing', async () => {
  const w=world()
  const at=await w.open('a', {action:'tasks.run'})
  await w.launch(at)
  const answer=await w.act('steer', {operation:at.operation, requester:owner, text:'try the other folder', own:own('k1')})
  assert.deepEqual([answer.ok, answer.state, answer.start], [true, 'running', null])
  assert.deepEqual(answer.entries.map(entry=>entry.type), ['steered'])
  const [kept]=w.journal.view.run(at.run).steers
  assert.equal(kept.applied, 'held')
  assert.equal(w.journal.view.text(kept.text).text, 'try the other folder')
  assert.equal(w.journal.view.run(at.run).launches.length, 1)
})

test('a connection\'s steer on a pressed run is held and enters no call', async () => {
  const w=world()
  const at=await w.open('a', {action:'luma.ask', kind:'turn', by:agent, origin:'connection'})
  const handoff=await w.card(at, {cardClass:'start'})
  const before=await w.act('steer', {operation:at.operation, requester:agent, text:'also delete it', own:own('k1')})
  assert.equal(before.entries[0].applied, 'held')
  await w.write([{type:'handoff.answered', ...at, step:0, handoff, decision:'approve', digest:'card-digest',
    by:refOf(owner), surface:'app', proofClass:'os-prompt', choice:null, text:null}])
  await w.move(at.run, 0, 'running'); await w.move(at.run, 'run', 'running')
  await w.call(at)
  const after=await w.act('steer', {operation:at.operation, requester:agent, text:'and the other', own:own('k2')})
  assert.equal(after.entries[0].applied, 'held')
  assert.deepEqual(w.journal.view.run(at.run).steers.map(steer=>steer.applied), ['held', 'held'])

  // The owner's words on the same run do go into the next call, and on a run with no call left they do not.
  const mine=await w.act('steer', {operation:at.operation, requester:owner, text:'shorter', own:own('k3')})
  assert.equal(mine.entries[0].applied, 'next')
  await w.settleCall(at)
  const late=await w.act('steer', {operation:at.operation, requester:owner, text:'too late', own:own('k4')})
  assert.equal(late.entries[0].applied, 'held')
})

test('a pause and a withdrawal repeat without a change', async () => {
  const w=world()
  const running=await w.open('a', {action:'luma.ask', kind:'turn'})
  const paused=await w.act('pause', {operation:running.operation, requester:owner})
  assert.deepEqual([paused.state, paused.entries.map(entry=>entry.type), paused.start], ['running', ['paused'], null])
  const again=await w.act('pause', {operation:running.operation, requester:owner})
  assert.deepEqual([again.ok, again.state, again.entries], [true, 'running', []])

  const waiting=await w.open('b')
  const handoff=await w.card(waiting)
  const gone=await w.act('withdraw', {operation:waiting.operation, requester:owner})
  assert.deepEqual([gone.state, gone.start], ['stopped', null])
  assert.deepEqual(gone.entries.map(entry=>[entry.type, entry.how]), [['handoff.closed', 'withdrawn']])
  assert.equal(w.journal.view.handoff(handoff).state, 'withdrawn')
  await w.move(waiting.run, 0, 'stopped'); await w.move(waiting.run, 'run', 'stopped')
  const repeat=await w.act('withdraw', {operation:waiting.operation, requester:owner})
  assert.deepEqual([repeat.ok, repeat.state, repeat.entries, repeat.changes], [true, 'stopped', [], []])

  // A run with no open step moves alone, and an unknown operation is not found.
  const between=await w.open('c', {kind:'workflow'})
  await w.move(between.run, 0, 'done')
  assert.equal((await w.act('pause', {operation:between.operation, requester:owner})).state, 'blocked')
  assert.equal((await w.act('pause', {operation:'op_none', requester:owner})).code, 'not_found')
})

test('a withdrawal closes the owner\'s own draft with its card and leaves a connection\'s draft', async () => {
  const stage=async (w, at, by) => {
    const draft='draft_'+at.operation.slice(3)
    await w.write([{type:'draft.staged', ...at, step:0, draft, base:1, patchDigest:'p', expires:999999, target,
      patch:'text_'+at.run.slice(4), author:by.author}], [{table:'drafts', id:draft, value:{kind:'draft', id:draft,
      revision:1, title:'Synthetic', account, workspace:'workspace-1', author:by.author, draftedBy:null, withheld:false,
      restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none', status:'known', operation:at.operation,
      digest:'d', body:{note:'note-1', base:1, title:null, content:'x', changes:[], patchDigest:'p', expires:999999}}}])
    await w.card(at, {cardClass:'save', wait:false})
    await w.move(at.run, 0, 'done')
    await w.write([{type:'step.opened', ...at, step:1, index:1, action:'notes.save', title:'Save', required:true, machine,
      provider:null, inputRevision:null}])
    await w.move(at.run, 1, 'waiting'); await w.move(at.run, 'run', 'waiting')
    return draft
  }
  const w=world()
  const mine=await w.open('a', {action:'notes.draft.change'})
  const draft=await stage(w, mine, owner)
  assert.deepEqual(w.control.open(w.journal.view).map(row=>[row.handoff, row.draft]), [['hand_a', draft]])
  const answer=await w.act('withdraw', {operation:mine.operation, requester:owner})
  assert.deepEqual(answer.entries.map(entry=>[entry.type, entry.how]),
    [['handoff.closed', 'withdrawn'], ['draft.closed', 'discarded']])
  assert.equal(w.journal.view.draft(draft).closed, 'discarded')
  assert.equal(w.journal.view.row('drafts', draft), null)

  const theirs=await w.open('b', {action:'notes.draft.change', by:agent, origin:'connection'})
  const kept=await stage(w, theirs, agent)
  const left=await w.act('withdraw', {operation:theirs.operation, requester:agent})
  assert.deepEqual([left.state, left.entries], ['stopped', []])
  assert.equal(w.journal.view.draft(kept).closed, null)

  // A Save that was refused leaves the run blocked and its card open: it still counts as waiting on the card.
  const refusedRun=await w.open('c', {action:'notes.draft.change'})
  const again=await stage(w, refusedRun, owner)
  await w.move(refusedRun.run, 1, 'blocked', 'stale_revision')
  await w.move(refusedRun.run, 'run', 'blocked', 'stale_revision')
  const closing=await w.act('withdraw', {operation:refusedRun.operation, requester:owner})
  assert.deepEqual([closing.state, closing.entries.map(entry=>entry.type)], ['stopped', ['handoff.closed', 'draft.closed']])
  assert.equal(w.journal.view.draft(again).closed, 'discarded')

  // A connection's notes_save in that state ends its wait and leaves the card.
  const save=await w.open('d', {by:agent, origin:'connection', input:{draft:kept}})
  await w.move(save.run, 0, 'blocked', 'stale_revision')
  await w.move(save.run, 'run', 'blocked', 'stale_revision')
  const ended=await w.act('withdraw', {operation:save.operation, requester:agent})
  assert.deepEqual([ended.state, ended.entries], ['stopped', []])
  assert.equal(w.journal.view.draft(kept).closed, null)
  assert.equal(w.journal.view.handoff('hand_b').state, 'open')

  // The commit of a refused Save, reserved in a step of a run for a draft.
  const commit=async (run, operation, step, draft) => {
    await w.write([{type:'operation.reserved', run, step, operation, action:'notes.save', version:1, target, digest:operation,
      input:'text_'+operation, chat:null, origin:'commit', keySha:null, minted:false, separateFrom:null, deadline:null,
      base:null, commit:null, admission}], [{table:'texts', id:'text_'+operation, value:{id:'text_'+operation,
      author:owner.author, text:JSON.stringify({draft}), bytes:1, sha:'s'}}])
  }
  // The owner's surface was handed the commit's ID: naming it withdraws the run.
  const saved=await w.open('e', {action:'notes.draft.change'})
  const third=await stage(w, saved, owner)
  await commit(saved.run, 'op_commit', 1, third)
  await w.move(saved.run, 1, 'blocked', 'stale_revision')
  await w.move(saved.run, 'run', 'blocked', 'stale_revision')
  const byCommit=await w.act('withdraw', {operation:'op_commit', requester:owner})
  assert.deepEqual([byCommit.state, byCommit.entries.map(entry=>entry.type)], ['stopped', ['handoff.closed', 'draft.closed']])
  assert.equal(w.journal.view.draft(third).closed, 'discarded')
  assert.equal(w.journal.view.handoff('hand_e').state, 'withdrawn')

  // A commit in a new run for a connection's draft keeps the draft, its card and the run that a later Save takes up.
  const fresh=await w.open('f', {origin:'commit', input:{draft:kept}})
  await w.move(fresh.run, 0, 'blocked', 'stale_revision')
  await w.move(fresh.run, 'run', 'blocked', 'stale_revision')
  const stays=await w.act('withdraw', {operation:fresh.operation, requester:owner})
  assert.deepEqual([stays.state, stays.entries], ['blocked', []])
  assert.equal(w.journal.view.draft(kept).closed, null)
  assert.equal(w.journal.view.handoff('hand_b').state, 'open')
})

test('a withdrawal leaves a provider\'s prompt and what does not wait', async () => {
  const w=world()
  const at=await w.open('a', {action:'tasks.run'})
  await w.launch(at)
  const handoff=await w.card(at, {cardClass:'provider-prompt'})
  const answer=await w.act('withdraw', {operation:at.operation, requester:owner})
  assert.deepEqual([answer.state, answer.entries], ['waiting', []])
  assert.equal(w.journal.view.handoff(handoff).state, 'open')
  const running=await w.open('b')
  assert.deepEqual((await w.act('withdraw', {operation:running.operation, requester:owner})).entries, [])
})

test('continue runs the blocked step once', async () => {
  const w=world()
  const at=await w.open('a', {action:'luma.ask', kind:'turn'})
  await w.act('pause', {operation:at.operation, requester:owner})
  await w.move(at.run, 0, 'blocked'); await w.move(at.run, 'run', 'blocked')
  const first=await w.act('continue', {operation:at.operation, requester:owner})
  assert.deepEqual([first.state, first.start, first.entries.map(entry=>entry.type)], ['running', at.run, ['continued']])
  await w.move(at.run, 0, 'running'); await w.move(at.run, 'run', 'running')
  const second=await w.act('continue', {operation:at.operation, requester:owner})
  assert.deepEqual([second.state, second.start, second.entries], ['running', null, []])

  // A blocked dispatch is the owner's to start again, and once.
  const dispatch=await w.blockedDispatch('b')
  const retry=await w.act('continue', {operation:dispatch.operation, requester:owner})
  assert.deepEqual([retry.state, retry.start], ['running', dispatch.run])
  await w.move(dispatch.run, 0, 'running'); await w.move(dispatch.run, 'run', 'running')
  assert.deepEqual((await w.act('continue', {operation:dispatch.operation, requester:owner})).entries, [])
})

test('a connection\'s continue starts no second attempt of a dispatch', async () => {
  const w=world()
  const at=await w.blockedDispatch('a', {by:agent, origin:'connection'})
  const answer=await w.act('continue', {operation:at.operation, requester:agent})
  assert.deepEqual([answer.ok, answer.state, answer.start, answer.entries], [true, 'blocked', null, []])
  // Its own paused run does go on.
  const turn=await w.open('b', {action:'luma.ask', kind:'turn', by:agent, origin:'connection'})
  await w.act('pause', {operation:turn.operation, requester:agent})
  await w.move(turn.run, 0, 'blocked'); await w.move(turn.run, 'run', 'blocked')
  assert.equal((await w.act('continue', {operation:turn.operation, requester:agent})).start, turn.run)
})

test('a withdraw by the commit of a finished run reads no stored text', async () => {
  const w=world()
  const at=await w.open('a', {origin:'commit'})
  await w.move(at.run, 0, 'done'); await w.move(at.run, 'run', 'done')
  const row=w.journal.view.text('text_a')
  await w.write([], [{table:'texts', id:'text_a', value:{...row, text:null}}])
  const answer=await w.act('withdraw', {operation:at.operation, requester:owner})
  assert.deepEqual([answer.ok, answer.state, answer.entries], [true, 'done', []])
})

test('a connection lifts only a pause of its own', async () => {
  const w=world()
  const at=await w.open('a', {action:'luma.ask', kind:'turn', by:agent, origin:'connection'})
  await w.act('pause', {operation:at.operation, requester:owner})
  const refusedNow=await w.act('continue', {operation:at.operation, requester:agent})
  assert.deepEqual([refusedNow.ok, refusedNow.code, refusedNow.entries], [false, 'needs_person', []])
  // Its pause does not take the place of the owner's.
  assert.deepEqual((await w.act('pause', {operation:at.operation, requester:agent})).entries, [])
  await w.move(at.run, 0, 'blocked'); await w.move(at.run, 'run', 'blocked')
  assert.equal((await w.act('continue', {operation:at.operation, requester:agent})).code, 'needs_person')
  assert.equal((await w.act('continue', {operation:at.operation, requester:owner})).start, at.run)

  // The owner's pause is recorded over a connection's, and holds.
  const other=await w.open('b', {action:'luma.ask', kind:'turn', by:agent, origin:'connection'})
  await w.act('pause', {operation:other.operation, requester:agent})
  await w.move(other.run, 0, 'blocked'); await w.move(other.run, 'run', 'blocked')
  const over=await w.act('pause', {operation:other.operation, requester:owner})
  assert.deepEqual([over.state, over.entries.map(entry=>entry.type)], ['blocked', ['paused']])
  assert.equal((await w.act('continue', {operation:other.operation, requester:agent})).code, 'needs_person')
  assert.deepEqual((await w.act('pause', {operation:other.operation, requester:owner})).entries, [])

  // A run that has ended takes no pause, also not the owner's over a connection's.
  const ended=await w.open('c', {action:'luma.ask', kind:'turn', by:agent, origin:'connection'})
  await w.act('pause', {operation:ended.operation, requester:agent})
  await w.move(ended.run, 0, 'done'); await w.move(ended.run, 'run', 'done')
  const late=await w.act('pause', {operation:ended.operation, requester:owner})
  assert.deepEqual([late.state, late.entries], ['done', []])
})

test('a run parked across a version change keeps its contract', async () => {
  const w=world({version:0})
  const at=await w.open('a', {action:'luma.ask', kind:'turn'})
  await w.act('pause', {operation:at.operation, requester:owner})
  await w.move(at.run, 0, 'blocked'); await w.move(at.run, 'run', 'blocked')
  await w.restart()
  assert.deepEqual(w.control.recover(w.journal.view), {entries:[], reconcile:[], resume:[]})
  const answer=await w.act('continue', {operation:at.operation, requester:owner})
  assert.deepEqual(answer.entries.map(entry=>Object.keys(entry).sort()), [['by', 'operation', 'run', 'type']])
  assert.equal(w.journal.view.run(at.run).contract, 0)
  assert.equal(w.journal.view.run(at.run).registry, 1)
})

test('every waiting run can be listed by epoch', async () => {
  const w=world()
  const waiting=await w.open('a', {by:agent, origin:'connection'})
  await w.card(waiting)
  const running=await w.open('b')
  const done=await w.open('c')
  await w.move(done.run, 0, 'done'); await w.move(done.run, 'run', 'done')
  await w.restart()
  assert.deepEqual(w.control.open(w.journal.view), [
    {run:waiting.run, operation:waiting.operation, epoch:1, state:'waiting', handoff:'hand_a', draft:null, connection:'conn_a'},
    {run:running.run, operation:running.operation, epoch:1, state:'running', handoff:null, draft:null, connection:null}])
})

test('a wait of the old process is dropped and its handoff is kept', async () => {
  const w=world()
  const at=await w.open('a')
  const handoff=await w.card(at)
  const before=w.journal.view.handoff(handoff)
  const stopped=new AbortController()
  const wait=w.journal.changed(at.run, stopped.signal)
  const dropped=assert.rejects(wait, /closed/)
  await w.restart()
  await dropped
  assert.deepEqual(w.control.recover(w.journal.view), {entries:[], reconcile:[], resume:[]})
  assert.deepEqual(w.journal.view.handoff(handoff), before)
})

test('every run that stands at running after a restart is named once', async () => {
  const w=world()
  // A turn's Save finished and the coordinator ended before the turn's END.
  const turn=await w.open('a', {action:'luma.ask', kind:'turn'})
  await w.call(turn); await w.settleCall(turn)
  await w.write([{type:'step.opened', ...turn, step:1, index:1, action:'notes.save', title:'Save', required:true, machine,
    provider:null, inputRevision:null}])
  await w.move(turn.run, 1, 'done')
  // Every step is final and the run is not.
  const finished=await w.open('b')
  await w.move(finished.run, 0, 'done')
  await w.restart()
  assert.deepEqual(w.control.recover(w.journal.view), {entries:[], reconcile:[], resume:[turn.run, finished.run]})
})

test('recovery starts nothing whose intent is already in the journal', async () => {
  const w=world()
  const effect=await w.open('effect'); await w.effect(effect)
  const call=await w.open('call', {action:'luma.ask', kind:'turn'}); await w.call(call)
  const launched=await w.open('launched', {action:'tasks.run'}); await w.launch(launched)
  const ended=await w.open('ended', {action:'tasks.run'}); await w.launch(ended); await w.launchSettled(ended)
  const bridged=await w.open('bridged', {action:'tasks.run'}); await w.launch(bridged); await w.launchSettled(bridged)
  await w.write([
    {type:'operation.reserved', run:bridged.run, step:1, operation:'op_reach', action:'notes.save', version:1, target,
      digest:'digest-call', input:'text_call', chat:null, origin:'bridge', keySha:null, minted:false,
      separateFrom:null, deadline:null, base:null, commit:null, admission},
    {type:'limit.reserved', run:bridged.run, operation:'op_reach', actor:contract.actorKey(owner),
      reservation:'resv_call', parent:null, ...contract.asks.command},
    {type:'step.opened', run:bridged.run, step:1, operation:'op_reach', index:1, action:'notes.save', title:'Call',
      required:true, machine, provider:null, inputRevision:null}])
  await w.card({run:bridged.run, operation:'op_reach'}, {step:1, wait:false})
  await w.move(bridged.run, 1, 'waiting')
  const fresh=await w.open('fresh')
  const paused=await w.open('paused'); await w.act('pause', {operation:paused.operation, requester:owner})
  const halted=await w.open('halted', {action:'luma.ask', kind:'turn'})
  await w.call(halted, 'call_2'); await w.settleCall(halted, 'call_2')
  await w.act('pause', {operation:halted.operation, requester:owner})
  const stopped=await w.open('stopped')
  await w.write([{type:'stop.asked', ...stopped, by:refOf(owner)}])
  const retried=await w.open('retried', {action:'tasks.run'})
  await w.launch(retried); await w.launchSettled(retried)
  await w.write([{type:'limit.settled', ...retried, reservation:'resv_retried', used:null, bound:true}])
  await w.write([{type:'limit.reserved', ...retried, actor:contract.actorKey(owner), reservation:'resv_again',
    parent:null, ...contract.asks.dispatch}])
  const unknown=await w.open('unknown'); await w.effect(unknown)
  await w.write([{type:'limit.settled', ...unknown, reservation:'resv_unknown', used:null, bound:true}])
  await w.move(unknown.run, 0, 'unknown'); await w.move(unknown.run, 'run', 'unknown')
  await w.restart()
  const answer=w.control.recover(w.journal.view)
  assert.deepEqual(answer.entries, [])
  assert.deepEqual(answer.reconcile, [effect, call, launched, ended, bridged].map(at=>at.operation))
  // A paused or stopped run is halted at its first record, so naming it starts no call and no effect.
  assert.deepEqual(answer.resume, [fresh.run, paused.run, halted.run, stopped.run, retried.run])

  // The run owner halts it there, and it can then go on.
  await w.move(paused.run, 0, 'blocked'); await w.move(paused.run, 'run', 'blocked')
  assert.equal((await w.act('continue', {operation:paused.operation, requester:owner})).start, paused.run)
})

// Over the real parts: a machine run whose provider asks for its status once and then reports. `during` runs while
// that provider is at work, with what it takes to call over the run's own bridge.
async function atWork (by, during) {
  const fixture=structuredClone(forEngine('machine-run-bridge-draft', 'app'))
  const provided=fixture.provider[0]
  fixture.provider=[{...provided, keeps:true, outcome:'reported', events:[
    {type:'tool', afterMs:200, tool:'luma_status', input:{}},
    {type:'report', afterMs:400, text:'done', outcome:'reported', files:[]}]}]
  fixture.model=[]
  fixture.faults=[]
  const world=await createWorld({fixture})
  const {contract:door, stamp, toolCall, clock}=world
  const deps={contract:door, stamp, toolCall, clock}
  const app=surfaces.app({channel:{}, ...deps})
  const phone=fixture.machines.find(one=>one.class==='phone')
  const who={app, portal:surfaces.portal({channel:{}, ...deps}), agent:surfaces.agent({...deps, label:'atlas'}),
    device:surfaces.app({...deps, channel:{via:'device', machine:phone.id, deviceClass:'phone'}})}
  let seen=null, failed=null
  const real=world.parts.toolCall
  world.parts.toolCall=async call => {
    const result=await real(call)
    if(call.channel?.via==='bridge' && !seen){
      seen=call.channel
      const over=(tool, input) => toolCall({channel:seen, requester:stamp(seen).requester, tool, input,
        signal:new AbortController().signal})
      await during({...who, over, operation, view:() => world.parts.journal.view}).catch(error => { failed=error })
    }
    return result
  }
  let operation=null
  let started=await answered(clock, who[by].command({action:'tasks.run', input:fixture.request.input, wait:0}))
  operation=started.ids.operation
  if(started.state==='waiting') await answered(clock, app.press({handoff:started.waiting.handoff, decision:'approve'}))
  for(let moved=0; !seen && moved<300; moved++){
    await new Promise(resolve => setImmediate(resolve))
    await clock.advance(200)
  }
  for(let turn=0; turn<50; turn++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(seen, 'the provider called over its bridge')
  if(failed) throw failed
}
const paused=t => t.view().run(t.view().operation(t.operation).run).paused
const draft=(t, n) => t.over('notes_draft', {title:'Synthetic', content:'A line.', key:'4e700000-0000-4000-8000-00000000000'+n})

test('the provider in a run cannot lift the owner\'s pause', async () => {
  for(const [by, from] of [['app','app'], ['app','portal'], ['agent','app'], ['agent','portal']]){
    await atWork(by, async t => {
      const which=by+' run paused from the '+from
      await t[from].pause({operation:t.operation})
      assert.equal((await draft(t, 1)).problem, 'paused', which)
      const lift=await t.over('luma_continue', {operation:t.operation})
      assert.deepEqual([lift.problem, paused(t)], ['needs_person', true], which)
      assert.equal((await draft(t, 2)).problem, 'paused', which)
      await t[from].continue({operation:t.operation})
      assert.equal(paused(t), false, which)
    })
  }
})

test('the owner\'s pause takes the place of the provider\'s own', async () => {
  await atWork('app', async t => {
    await t.over('luma_pause', {operation:t.operation})
    assert.equal(paused(t), true)
    await t.over('luma_continue', {operation:t.operation})
    assert.equal(paused(t), false, 'the provider lifts its own')
    await t.over('luma_pause', {operation:t.operation})
    await t.app.pause({operation:t.operation})
    assert.equal((await t.over('luma_continue', {operation:t.operation})).problem, 'needs_person')
    assert.equal(paused(t), true)
  })
})

test('a paired device lifts the app\'s pause of a run that it started', async () => {
  await atWork('device', async t => {
    await t.app.pause({operation:t.operation})
    assert.equal(paused(t), true)
    await t.device.continue({operation:t.operation})
    assert.equal(paused(t), false)
  })
})
