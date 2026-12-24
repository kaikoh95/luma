// The reader of a chat (Contract 5.13, part 2) over the real journal and the simulated store. All of it is synthetic.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { createHistory } from '../hub/chat-history.js'
import { createStore } from './simulator/store.js'

const all = ['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves = {
  running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]
}

const HOME = 'm-home', LAPTOP = 'm-laptop'
const person = (kind, extra={}) => ({ kind, id:kind+'-1', account:{id:'acct-1', standing:'owner'}, workspace:'ws-1',
  machine:HOME, grant:'none', origin:'none', author:{kind:'owner', id:'acct-1', label:'none'}, ...extra })
const app = person('coordinator'), portal = person('web'), phone = person('device')
const refOf = q => ({ kind:q.kind, id:q.id, account:q.account.id, machine:q.machine, grant:q.grant, origin:q.origin })
const agentRef = { kind:'connection', id:'conn_a', account:'acct-1', machine:'m-agent', grant:1, origin:{connection:'conn_a', grant:1} }
const owner = { kind:'owner', id:'acct-1', label:'none' }
const provider = { kind:'provider', id:'synthetic', label:'none' }

const shaOf = text => 'sha256:'+createHash('sha256').update(Buffer.from(text)).digest('hex')
const textRow = (id, text, author=owner) => ({ table:'texts', id, value:{ id, author, text, bytes:Buffer.byteLength(text), sha:shaOf(text) } })
const itemRow = (table, kind, id, body, extra={}) => ({ table, id, value:{ kind, id, revision:1, title:null, account:'acct-1',
  workspace:'ws-1', author:owner, draftedBy:null, withheld:false, restrictedTo:'none', draftOf:'none', ownerOfChat:'none',
  universe:'none', status:'known', operation:null, digest:null, body, ...extra } })

function world () {
  let now = 1000
  const clock = { now:()=>now, sleep:async()=>{} }
  const store = createStore({clock})
  const journal = openJournal({ store, clock, moves, versions:[1,0] })
  const write = (entries, changes=[]) => journal.transact(()=>({entries, changes, value:null}), {flush:true})
  return { journal, view:journal.view, write, tick:(by=1)=>{ now+=by }, at:()=>now }
}

// One run of a chat: opened, asked, and where it is given answered and moved on.
function turn (w, {chat, run, text='ask of '+run, answer=null, state=answer===null?'running':'done', reason=null, kind='turn',
  parent=null, requester=refOf(app), action='luma.ask', input=null, references=null, about=null, turnId='turn_'+run, steps=[]}) {
  const head = (entry, extra={}) => ({ epoch:1, workspace:'ws-1', account:requester.account, requester, run, step:null,
    operation:'op_'+run, ...entry, ...extra })
  const sent = input ?? { text, ...(references && {references}) }
  const entries = [
    head({ type:'run.opened', chat, turn:kind==='turn'?turnId:null, kind, parent, contract:1, registry:1, asked:[0],
      deadline:null, automation:null, draftedBy:null, about }),
    head({ type:'operation.reserved', action, version:1, target:{kind:'none', id:'none', revision:null}, digest:'d', input:'text_in_'+run,
      chat, origin:'none', keySha:'k', minted:false, separateFrom:null, deadline:null, base:null, commit:null,
      admission:{ via:'app', connection:'none', grant:'none', epoch:1, registry:1, switches:null, standing:'owner',
        constellation:'c-1', review:false, at:w.at() } }),
    head({ type:'step.opened', index:0, action, title:'Title of '+action, required:true, machine:HOME, provider:null,
      inputRevision:null }, {step:0}),
    ...steps.map(s=>head({ type:'step.opened', required:true, machine:HOME, provider:null, inputRevision:null, ...s },
      {step:s.index}))
  ]
  const changes = [textRow('text_in_'+run, JSON.stringify(sent))]
  if (answer !== null) {
    changes.push(textRow('text_out_'+run, answer, provider))
    entries.push(head({ type:'effect.settled', receipt:{ v:1, id:'rcpt_'+run, operation:'op_'+run, action, version:1,
      target:{kind:'none', id:'none', revision:null}, digest:'d', run, step:0, epoch:1, executor:{kind:'coordinator', machine:HOME},
      attempt:1, outcome:'done', proof:'reported_by_provider', revision:null,
      evidence:{kind:action==='luma.ask'?'answer':'report', ref:'text_out_'+run, sha:shaOf(answer)}, approver:null,
      requester, at:w.at() } }, {step:0}))
  }
  if (state !== 'running') {
    entries.push(head({ type:'state', of:0, from:'running', to:state, reason }, {step:0}),
      head({ type:'state', of:'run', from:'running', to:state, reason }))
  }
  return { entries, changes }
}
const add = async (w, options) => { w.tick(); const made = turn(w, options); await w.write(made.entries, made.changes) }
const steer = (run, id, text) => ({ entries:[{ type:'steered', epoch:1, workspace:'ws-1', account:'acct-1',
  requester:refOf(app), run, step:null, operation:'op_'+run, text:id, applied:'now' }], changes:[textRow(id, text)] })
const chatRow = (id, turns, extra={}) => itemRow('chats', 'chat', id,
  { rows:turns.flatMap(t=>t.ask?[{author:owner, text:t.ask.text, at:t.at}]:[]), turns, files:[] }, extra)
const old = (turnId, ask, answer, extra={}) => ({ turn:turnId, at:extra.at??10, source:'app', self:'x',
  ask:ask===null?null:{text:ask, cut:false}, answer:answer===null?null:{text:answer, cut:false}, other:[], state:'done',
  detail:null, machine:null, parent:null, delegates:[], usage:null, execution:null, was:null, ...extra })
const mark = (chat, fields) => textRow('chatmark_'+chat, JSON.stringify({ v:1, title:null, archived:false, deleted:null,
  gone:null, ...fields }))

// hub/chat-cards.js is built beside this piece: these stand for its four values (Contract 5.15, 5).
const named = t => typeof t==='string' ? t : t.turn
const cards = {
  activityOf:(view, t) => ({ of:named(t) }),
  resultsOf:(view, t, {words}) => [{ of:named(t), words }],
  sourcesOf:(view, t) => [{ of:named(t) }],
  origin:(view, query) => ({ kind:'artefact', ...query })
}
const none = { has:()=>false, add:()=>{}, signedOut:()=>false, away:()=>false }
const reader = (options={}) => createHistory({ local:none, machine:HOME, cards, ...options })
const notFound = fn => assert.throws(fn, error=>error.code==='not_found' && error.status===404 && !/Secret/.test(JSON.stringify(error)+error.message))

const ids = page => page.turns.map(t=>t.id)

test('over a view of the simulator: 60 turns by pages of 20 from both ends and around one turn, no turn twice and none missing, also when a turn comes between two pages', async () => {
  const w = world(), history = reader()
  const imported = [1,2,3,4,5].map(n=>old('old-'+n, 'ask '+n, 'answer '+n, {at:n}))
  await w.write([], [chatRow('c1', imported)])
  for (let n=6; n<=60; n++) await add(w, {chat:'c1', run:'r'+n, turnId:'t'+n, answer:'answer '+n})
  const every = [1,2,3,4,5].map(n=>'old-'+n).concat(Array.from({length:55}, (_, i)=>'t'+(i+6)))

  const first = history.page(w.view, app, {chat:'c1', limit:20})
  assert.deepEqual(ids(first), every.slice(40))
  assert.equal(first.after, null)
  await add(w, {chat:'c1', run:'r61', turnId:'t61', answer:'late'})
  const second = history.page(w.view, app, {chat:'c1', limit:20, before:first.before})
  const third = history.page(w.view, app, {chat:'c1', limit:20, before:second.before})
  assert.deepEqual([...ids(third), ...ids(second), ...ids(first)], every)
  assert.equal(third.before, null)

  const grown = [...every, 't61']
  // From the oldest end forward.
  let page = history.page(w.view, app, {chat:'c1', limit:20, around:'old-1'})
  const forward = [...ids(page)]
  assert.equal(page.before, null)
  while (page.after) {
    page = history.page(w.view, app, {chat:'c1', limit:20, after:page.after})
    forward.push(...ids(page))
  }
  assert.deepEqual(forward, grown)

  const middle = history.page(w.view, app, {chat:'c1', limit:20, around:'t30'})
  assert.equal(middle.turns.length, 20)
  assert.ok(ids(middle).includes('t30'))
  let back = middle, ahead = middle
  const whole = [...ids(middle)]
  while (back.before) { back = history.page(w.view, app, {chat:'c1', limit:20, before:back.before}); whole.unshift(...ids(back)) }
  while (ahead.after) { ahead = history.page(w.view, app, {chat:'c1', limit:20, after:ahead.after}); whole.push(...ids(ahead)) }
  assert.deepEqual(whole, grown)

  // No place gives the newest, and never more than 20.
  assert.deepEqual(ids(history.page(w.view, app, {chat:'c1', limit:500})), grown.slice(-20))
  await w.journal.close()
})

test('a page reads no run that lies outside it, and holds at most 200,000 characters and always one turn', async () => {
  const w = world(), history = reader()
  for (let n=1; n<=30; n++) await add(w, {chat:'c1', run:'r'+n, answer:'x'.repeat(8000), text:'y'.repeat(8000)})
  const read = new Set()
  const counted = {...w.view, run:id=>{ read.add(id); return w.view.run(id) }}
  const page = history.page(counted, app, {chat:'c1', limit:5})
  assert.equal(page.turns.length, 5)
  // The first run of the chat says whose it is and what it is called. The last says how the chat stands.
  assert.deepEqual([...read].sort(), ['r1','r26','r27','r28','r29','r30'].sort())
  const full = history.page(w.view, app, {chat:'c1'})
  assert.ok(full.turns.length < 20 && full.turns.length > 1)
  assert.ok(JSON.stringify(full.turns).length <= 200000)
  await w.journal.close()
})

test('list of 1,000 chats: the first page reads 25 of them. The search finds an answer in the oldest. A chat that moves up is never lost', async () => {
  const w = world(), history = reader()
  const name = n => 'c'+String(n).padStart(4,'0')
  for (let from=0; from<1000; from+=100) {
    const entries = [], changes = []
    for (let n=from; n<from+100; n++) {
      w.tick()
      const made = turn(w, {chat:name(n), run:'r'+n, text:'question '+n, answer:n===0?'Die Antwort heißt Zürich-marker':'reply '+n})
      entries.push(...made.entries)
      changes.push(...made.changes)
    }
    await w.write(entries, changes)
  }
  const read = new Set()
  const counted = {...w.view, run:id=>{ read.add(w.view.run(id).chat); return w.view.run(id) },
    chat:id=>{ read.add(id); return w.view.chat(id) }}
  const first = history.list(counted, app, {})
  assert.equal(first.items.length, 25)
  assert.equal(read.size, 25)
  // The hundred chats of one append share their time, so they stand by ID.
  assert.equal(first.items[0].id, name(900))
  assert.deepEqual(first.items[0], { id:name(900), title:'question 900', at:first.items[0].at, state:'idle', archived:false,
    local:false, label:null, machine:null, turns:1 })
  assert.equal(history.list(w.view, app, {limit:500}).items.length, 50)

  const found = history.list(w.view, app, {query:'zurich-MARKER'})
  assert.deepEqual(found.items.map(i=>i.id), [name(0)])
  assert.match(found.items[0].line, /Zürich-marker/)

  const seen = new Set(first.items.map(i=>i.id))
  // A chat further down and one that was listed both move to the top between two pages.
  await add(w, {chat:name(500), run:'up1', answer:'again'})
  await add(w, {chat:name(910), run:'up2', answer:'again'})
  let cursor = first.next
  while (cursor) {
    const page = history.list(w.view, app, {cursor, limit:50})
    for (const item of page.items) seen.add(item.id)
    cursor = page.next
  }
  for (const item of history.list(w.view, app, {}).items) seen.add(item.id)
  assert.equal(seen.size, 1000)
  await w.journal.close()
})

test('the list filters by archived, waiting and running, and names the title of the mark before that of the row', async () => {
  const w = world(), history = reader()
  await w.write([], [chatRow('imported', [old('o1', 'what was asked\nsecond line', 'yes', {at:5})], {title:'Row title'}),
    chatRow('bare', [old('o2', 'z'.repeat(100), null, {at:6})])])
  await add(w, {chat:'asks', run:'r1', state:'waiting'})
  await add(w, {chat:'runs', run:'r2'})
  await add(w, {chat:'broke', run:'r3', state:'blocked', reason:'limit_reached'})
  await add(w, {chat:'put-away', run:'r4', answer:'ok'})
  await w.write([], [mark('put-away', {archived:true, title:'Kept'})])
  const listed = filter => history.list(w.view, app, {filter}).items
  assert.deepEqual(listed().map(i=>i.id), ['broke','runs','asks','bare','imported'])
  assert.deepEqual(listed('archived').map(i=>[i.id,i.title,i.archived]), [['put-away','Kept',true]])
  assert.deepEqual(listed('waiting').map(i=>i.id), ['asks'])
  assert.deepEqual(listed('running').map(i=>i.id), ['runs'])
  const by = Object.fromEntries(listed().map(i=>[i.id,i]))
  assert.deepEqual([by.asks.state, by.runs.state, by.broke.state, by.imported.state], ['waiting','running','attention','idle'])
  assert.equal(by.imported.title, 'Row title')
  assert.equal(by.imported.at, 5)
  assert.equal(by.bare.title, 'z'.repeat(72))
  assert.throws(()=>history.list(w.view, app, {filter:'nope'}), error=>error.code==='invalid_input')
  assert.throws(()=>history.list(w.view, app, {cursor:'nonsense'}), error=>error.code==='invalid_input')
  await w.journal.close()
})

test('an answer of 200,000 characters: a page holds 8,000 of it and text reads the rest', async () => {
  const w = world(), history = reader()
  // A character of two code units lies across the 8,000th place.
  const answer = 'a'.repeat(7999)+'😀'+'b'.repeat(200000-8001)
  await add(w, {chat:'c1', run:'r1', answer})
  const part = reader().page(w.view, app, {chat:'c1'}).turns[0].answer
  assert.equal(part.id, 'text_out_r1')
  assert.equal(part.length, 200000)
  assert.equal(part.text, 'a'.repeat(7999))
  // A reader that drew no page first finds the text too.
  let read = part.text
  while (read.length < 200000) {
    const more = history.text(w.view, app, {id:part.id, from:read.length})
    assert.ok(more.text.length <= 64000 && more.text.length > 0)
    assert.deepEqual([more.id, more.from, more.to, more.length], [part.id, read.length, read.length+more.text.length, 200000])
    read += more.text
  }
  assert.equal(read, answer)
  assert.equal(history.text(w.view, app, {id:'text_in_r1'}).text, 'ask of r1')
  notFound(()=>history.text(w.view, app, {id:'text_nope'}))
  await w.journal.close()
})

test('a member, another account, a deleted and a gone chat, and a local one for each requester that away names answer alike not_found', async () => {
  const w = world()
  const away = new Set(['web','device'])
  const local = { ...none, has:chat=>chat==='held', away:q=>away.has(q.kind) }
  const history = reader({local})
  const member = { kind:'member', id:'acct-1-member', label:'none' }
  await w.write([], [
    chatRow('theirs', [old('o1', 'Secret member ask', 'a')], {title:'Secret title', author:member}),
    chatRow('foreign', [old('o2', 'Secret foreign ask', 'a')], {title:'Secret title', account:'acct-9'}),
    chatRow('dropped', [], {title:'Secret title', status:'deleted'})])
  await add(w, {chat:'other-runs', run:'r9', text:'Secret', requester:{...refOf(app), account:'acct-9'}})
  for (const chat of ['removed','vanished','held']) await add(w, {chat, run:'r-'+chat, text:'Secret '+chat, answer:'Secret'})
  await w.write([], [mark('removed', {deleted:{at:1, turns:['turn_r-removed']}}), mark('vanished', {gone:{device:'d1', at:1}})])

  const hidden = [[app,'theirs'], [app,'foreign'], [app,'dropped'], [app,'other-runs'], [app,'removed'], [app,'vanished'],
    [portal,'held'], [phone,'held'], [app,'never-was']]
  for (const [who, chat] of hidden) {
    assert.equal(history.sees(w.view, who, chat), false, chat)
    notFound(()=>history.page(w.view, who, {chat}))
    notFound(()=>history.head(w.view, who, chat))
    assert.equal(history.origin(w.view, who, {chat, turn:'turn_r-'+chat, id:'art_x'}), null)
    assert.ok(!history.list(w.view, who, {query:'Secret', limit:50}).items.some(i=>i.id===chat), chat)
  }
  notFound(()=>history.text(w.view, app, {id:'old:o1:ask'}))
  notFound(()=>history.text(w.view, app, {id:'text_in_r-removed'}))
  notFound(()=>history.text(w.view, portal, {id:'text_in_r-held'}))
  // The member sees their own, and the app sees the local one, marked as local.
  const theirs = person('coordinator', {account:{id:'acct-1', standing:'member'}, author:member})
  assert.equal(history.sees(w.view, theirs, 'theirs'), true)
  assert.equal(history.head(w.view, app, 'held').local, true)
  // Without the port the row says what is withheld, and the portal and a phone are away.
  await w.write([], [chatRow('withheld', [old('o3', 'q', 'a')], {withheld:true})])
  const bare = createHistory({ machine:HOME, cards })
  assert.deepEqual([app, portal, phone].map(q=>bare.sees(w.view, q, 'withheld')), [true,false,false])
  await w.journal.close()
})

test('a chat that a connection opened is seen by the owner with its label, and by no other connection', async () => {
  const w = world(), history = reader()
  await add(w, {chat:'agents', run:'r1', requester:agentRef, answer:'done'})
  const view = {...w.view, connection:id=>id==='conn_a'?{id, label:'atlas'}:null}
  assert.equal(history.head(view, app, 'agents').label, 'atlas')
  assert.equal(history.page(view, app, {chat:'agents'}).turns[0].by, 'agent')
  assert.equal(history.page(view, app, {chat:'agents'}).may.send, false)
  const other = person('connection', {id:'conn_b', origin:{connection:'conn_b', grant:1}})
  const same = person('connection', {id:'conn_a', origin:{connection:'conn_a', grant:1}})
  assert.equal(history.sees(view, other, 'agents'), false)
  assert.equal(history.sees(view, same, 'agents'), true)
  await w.journal.close()
})

test('a turn of a goal names it in about. A blocked web.read has the sentence that the caller gave in words, and its code without them', async () => {
  const w = world()
  await w.write([], [itemRow('goals', 'goal', 'goal-1', {requester:refOf(app), automation:null}, {title:'Water the plants'})])
  await add(w, {chat:'c1', run:'r1', about:{kind:'goal', id:'goal-1'}, state:'blocked', reason:'limit_reached',
    steps:[{index:1, action:'web.read', title:'Read a page'}]})
  await w.write([{ type:'state', epoch:1, workspace:'ws-1', account:'acct-1', requester:refOf(app), run:'r1', step:1,
    operation:'op_r1', of:1, from:'running', to:'blocked', reason:'limit_reached' }])
  const words = { 'web.read':{ limit_reached:{say:'That page asks to be read later.'} } }
  const said = reader({words}).page(w.view, app, {chat:'c1'}).turns[0]
  assert.deepEqual(said.about, {kind:'goal', id:'goal-1', title:'Water the plants'})
  assert.deepEqual([said.steps[1].reason, said.steps[1].say], ['limit_reached', 'That page asks to be read later.'])
  const plain = reader().page(w.view, app, {chat:'c1'}).turns[0]
  assert.deepEqual([plain.steps[1].reason, plain.steps[1].say], ['limit_reached', null])
  await w.journal.close()
})

test('every state and a paused run read in the TURN of a page. The values of hub/chat-cards.js come from a stand-in here', async () => {
  const w = world(), history = reader()
  for (const state of all) await add(w, {chat:'c1', run:'r_'+state, state, reason:state==='blocked'?'limit_reached':null})
  await add(w, {chat:'c1', run:'r_paused'})
  await w.write([{ type:'paused', epoch:1, workspace:'ws-1', account:'acct-1', requester:refOf(app), run:'r_paused',
    step:null, operation:'op_r_paused', by:refOf(portal) }])
  const turns = history.page(w.view, portal, {chat:'c1'}).turns
  assert.deepEqual(turns.map(t=>t.state), [...all, 'running'])
  assert.deepEqual(turns.map(t=>t.paused), [...all.map(()=>false), true])
  const blocked = turns[all.indexOf('blocked')]
  assert.deepEqual(blocked, { id:'turn_r_blocked', chat:'c1', run:'r_blocked', operation:'op_r_blocked', kind:'turn',
    at:blocked.at, by:'app', about:null,
    ask:{id:'text_in_r_blocked', author:owner, text:'ask of r_blocked', length:16, references:[]}, steers:[], answer:null,
    state:'blocked', reason:'limit_reached', paused:false, machine:null, parent:null,
    steps:[{index:0, action:'luma.ask', title:'Title of luma.ask', state:'blocked', reason:'limit_reached', say:null,
      required:true, machine:HOME, at:blocked.at}],
    cards:[], learn:true, activity:{of:'r_blocked'}, results:[{of:'r_blocked', words:{}}], sources:[{of:'r_blocked'}] })
  await w.journal.close()
})

test('steps, sources and texts stand apart in a turn, with its steers, references, open cards and other machine', async () => {
  const w = world(), history = reader()
  await add(w, {chat:'c1', run:'r1', answer:'Done.', state:'waiting', references:[{kind:'note', id:'n-1', revision:2}],
    steps:[{index:1, action:'person.step', title:'A word of a workflow', machine:LAPTOP}]})
  const said = steer('r1', 'text_steer', 'and also this')
  await w.write(said.entries, said.changes)
  await w.write([{ type:'handoff.raised', epoch:1, workspace:'ws-1', account:'acct-1', requester:refOf(app), run:'r1',
    step:1, operation:'op_r1', handoff:'hand_1', class:'question', reason:null, target:{kind:'note', id:'n-1', revision:null},
    digest:'d', card:'text_card', pinned:[], candidates:null, decline:null, prompt:null, expires:w.at()+1000,
    control:'answer', private:false, answerers:'owner' }], [textRow('text_card', '{}')])
  const [t] = history.page(w.view, app, {chat:'c1'}).turns
  assert.deepEqual(t.ask.references, [{v:1, kind:'note', workspace:'ws-1', id:'n-1', universe:null, revision:2, sub:null, label:null}])
  assert.deepEqual(t.steers.map(s=>[s.text.text, s.applied]), [['and also this','now']])
  assert.deepEqual(t.cards, ['hand_1'])
  assert.equal(t.steps[1].title, 'Your answer is needed')
  assert.equal(t.machine, LAPTOP)
  assert.equal(history.head(w.view, app, 'c1').machine, LAPTOP)
  assert.equal(history.text(w.view, app, {id:'text_steer'}).text, 'and also this')
  const may = history.page(w.view, app, {chat:'c1'}).may
  assert.deepEqual(may, {send:true, steer:true, archive:true, remove:false})
  await w.journal.close()
})

test('a command that a turn opened stands in its steps, a child run is a turn of its own, and an imported turn is earlier', async () => {
  const w = world(), history = reader()
  await w.write([], [chatRow('c1', [old('o1', 'old ask', 'old answer', {source:'portal', state:'unknown', machine:LAPTOP,
    parent:{chat:'p', turn:'pt'}})])])
  await add(w, {chat:'c1', run:'r1', answer:'ok'})
  await add(w, {chat:'c1', run:'cmd', kind:'command', parent:'r1', action:'notes.save', input:{draft:'x'}, state:'done'})
  await add(w, {chat:'c1', run:'kid', kind:'child', parent:'r1', action:'tasks.run', input:{goal:'do it'}})
  const page = history.page(w.view, app, {chat:'c1'})
  assert.deepEqual(page.turns.map(t=>[t.id, t.kind, t.by]),
    [['o1','earlier','portal'], ['turn_r1','turn','app'], ['kid','child','app']])
  assert.deepEqual(page.turns[1].steps.map(s=>s.action), ['luma.ask','notes.save'])
  assert.deepEqual(page.turns[2].parent, {chat:'c1', turn:'turn_r1'})
  assert.equal(page.turns[2].ask.text, 'do it')
  const [first] = page.turns
  assert.deepEqual(first.ask, {id:'old:o1:ask', author:owner, text:'old ask', length:7, references:[]})
  assert.deepEqual([first.run, first.state, first.machine, first.parent], [null, 'unknown', LAPTOP, {chat:'p', turn:'pt'}])
  assert.equal(history.text(w.view, app, {id:'old:o1:answer', from:4}).text, 'answer')
  // What a context draws from: the runs that are turns, oldest first.
  assert.deepEqual(history.forContext(w.view, 'c1'), ['r1','kid'])
  assert.deepEqual(history.forContext(w.view, 'none'), [])
  assert.equal(history.origin(w.view, app, {chat:'c1', turn:'turn_r1', id:'art_1'}).turn, 'r1')
  assert.equal(history.origin(w.view, app, {chat:'c1', turn:'o1', id:'art_1'}).turn.turn, 'o1')
  assert.equal(history.origin(w.view, app, {chat:'c1', turn:'nope', id:'art_1'}), null)
  await w.journal.close()
})

test('a text that was dropped is null with length 0, and a chat keeps its label after its machine is gone', async () => {
  const w = world(), history = reader()
  await add(w, {chat:'c1', run:'r1', answer:'gone soon'})
  const row = w.view.text('text_out_r1')
  await w.write([], [{table:'texts', id:row.id, value:{...row, text:null}}])
  const [t] = history.page(w.view, app, {chat:'c1'}).turns
  assert.deepEqual(t.answer, {id:'text_out_r1', author:provider, text:null, length:0, references:[]})
  assert.deepEqual(history.text(w.view, app, {id:row.id}), {id:row.id, from:0, to:0, length:0, text:null})
  await w.journal.close()
})

test('a queued follow-up stands beside its page', async () => {
  const w = world(), history = reader()
  await add(w, {chat:'c1', run:'r1'})
  assert.equal(history.page(w.view, app, {chat:'c1'}).queue, null)
  await w.write([], [textRow('chatqueue_c1', JSON.stringify({v:1, id:'q1', chat:'c1', text:'next'}))])
  assert.equal(history.page(w.view, app, {chat:'c1'}).queue.text, 'next')
  await w.journal.close()
})

test('chat, turn, text, run, call and file have their own IDs in a page', async () => {
  const w = world(), history = reader()
  await add(w, {chat:'c1', run:'r1', answer:'ok'})
  const {head, turns:[t]} = history.page(w.view, app, {chat:'c1'})
  const each = [head.id, t.id, t.ask.id, t.answer.id, t.run, t.operation]
  assert.equal(new Set(each).size, each.length)
  await w.journal.close()
})
