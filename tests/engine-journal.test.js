import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { openJournal, tableNames } from '../hub/engine-journal.js'
import { createIsolation } from '../hub/engine-isolation.js'
import { conformance, createStore } from './simulator/store.js'

// Plain data copied from Contracts N, S and J: this piece imports no other file of the step.
const all = ['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves = {
  running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]
}
const versions = [1,0]
const clockAt = start => {
  let now=start
  return { now:()=>++now, sleep:async()=>{} }
}

const actorRef = { kind:'connection', id:'conn_a', account:'acct-1', machine:'m-1', grant:2, origin:{connection:'conn_a', grant:2} }
const ownerRef = { kind:'coordinator', id:'m-0', account:'acct-1', machine:'m-0', grant:'none', origin:'none' }
const head = (entry, extra={}) => ({ epoch:1, workspace:'ws-1', account:'acct-1', requester:actorRef, run:'run_1', step:null, operation:'op_1', ...entry, ...extra })
const admission = { via:'local', connection:'conn_a', grant:2, epoch:1, registry:1, switches:null, standing:'owner', constellation:'c-1', review:false, at:5 }
const target = { kind:'note', id:'note-1', revision:1 }
const author = { kind:'owner', id:'acct-1', label:'none' }

const runOpened = (x={}) => head({ type:'run.opened', chat:'chat_1', turn:'turn_1', kind:'command', parent:null, contract:1, registry:1,
  asked:[0], deadline:null, automation:null, draftedBy:null }, x)
const reserved = (x={}) => head({ type:'operation.reserved', action:'notes.save', version:1, target, digest:'d1', input:'text_in',
  chat:null, origin:'connection', keySha:'k', minted:false, separateFrom:null, deadline:null, base:null, commit:null, admission }, x)
const limitReserved = (x={}) => head({ type:'limit.reserved', actor:'connection:conn_a', reservation:'resv_1', parent:null, runs:1,
  dispatches:0, calls:2, wallMs:1000, outputBytes:100, money:null, raises:0, asks:1, drafts:0, draftBytes:0, addresses:0,
  fetches:0, webBytes:0, localMs:0 }, x)
const limitSettled = (x={}, used=null) => head({ type:'limit.settled', reservation:'resv_1', used, bound:used===null }, x)
const stepOpened = (x={}, index=0) => head({ type:'step.opened', index, action:'notes.save', title:'Save', required:true,
  machine:'m-0', provider:null, inputRevision:null }, {step:index, ...x})
const receipt = (x={}) => ({ v:1, id:'rcpt_1', operation:'op_1', action:'notes.save', version:1, target, digest:'d1', run:'run_1',
  step:0, epoch:1, executor:{kind:'coordinator', machine:'m-0'}, attempt:1, outcome:'done', proof:'read_back', revision:2,
  evidence:{kind:'revision', ref:'note-1', sha:'s'}, approver:null, requester:actorRef, at:9, ...x })
const intended = (x={}) => head({ type:'effect.intended', receiptId:'rcpt_1', digest:'d1', target, draft:null,
  executor:{kind:'coordinator', machine:'m-0'}, deadline:99, approver:null }, {step:0, ...x})
const settledEffect = (x={}) => head({ type:'effect.settled', receipt:receipt() }, {step:0, ...x})
const stateEntry = (of, from, to, x={}) => head({ type:'state', of, from, to, reason:null }, {step:of==='run'?null:of, ...x})
const route = { connection:'p-1', provider:'synthetic', type:'api', model:'m', effort:null, host:'m-0', revision:1 }
const callIntended = (x={}) => head({ type:'call.intended', call:'call_1', purpose:'turn', route, parts:{request:12},
  transportBytes:120, restrictedTo:'none', caps:{calls:1, outputBytes:10, wallMs:10}, attempt:1 }, {step:0, ...x})
const usage = { input:5, cacheRead:0, cacheWrite:0, output:3, reasoning:0, source:'provider' }
const callSettled = (x={}) => head({ type:'call.settled', call:'call_1', outcome:'answered', kept:false, usage, reply:'text_reply', partial:false }, {step:0, ...x})
const learn = () => head({ type:'event', name:'learn', value:false })
const raised = (x={}, body={}) => head({ type:'handoff.raised', handoff:'hand_1', class:'approval', reason:null, target, digest:'card-d',
  card:'text_card', pinned:[{kind:'note', id:'note-1', revision:1, sha:'s'}], candidates:null, decline:'dd', prompt:null,
  expires:1000, control:'press', private:false, answerers:'owner', ...body }, {step:0, ...x})
const answered = (x={}, body={}) => head({ type:'handoff.answered', handoff:'hand_1', decision:'approve', digest:'card-d', by:ownerRef,
  surface:'app', proofClass:'os-prompt', choice:null, text:null, ...body }, {step:0, ...x})

const item = (id, x={}) => ({ kind:'note', id, revision:1, title:'Synthetic', account:'acct-1', workspace:'ws-1', author,
  draftedBy:null, withheld:false, restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none', status:'known',
  operation:null, digest:null, body:{text:'synthetic', diagrams:[], published:null}, ...x })
const textRow = (id, text) => ({ table:'texts', id, value:{ id, author, text, bytes:Buffer.byteLength(text), sha:'sha256:'+createHash('sha256').update(Buffer.from(text)).digest('hex') } })
const noteRow = (id, x) => ({ table:'notes', id, value:item(id,x) })

const open = (store, clock=clockAt(0)) => openJournal({ store, clock, moves, versions })
const fresh = () => {
  const clock=clockAt(0), store=createStore({clock})
  return { clock, store, journal:open(store, clock) }
}
const write = (journal, entries, changes=[], options={flush:true}) => journal.transact(()=>({entries, changes, value:'ok'}), options)
// What a reader can tell about the store: every entry and every row.
const picture = store => {
  const reader=store.copy(), {entries, tables}=reader.open()
  reader.close()
  return JSON.stringify([entries, Object.entries(tables).map(([name,map])=>[name,[...map]]).filter(([,rows])=>rows.length).sort()])
}

// One synthetic effect: admit, the effect with its changed row, the receipt read back.
const effect = [
  journal => write(journal, [runOpened(), reserved(), limitReserved(), stepOpened()], [textRow('text_in','{"draft":"d"}')]),
  journal => write(journal, [intended()], [noteRow('note-1',{revision:2, operation:'op_1', digest:'d1'})]),
  journal => write(journal, [settledEffect(), limitSettled({},{...zero(), runs:0}), stateEntry(0,'running','done'), stateEntry('run','running','done')])
]
function zero () {
  return { runs:0, dispatches:0, calls:0, wallMs:0, outputBytes:0, money:null, raises:0, asks:0, drafts:0, draftBytes:0,
    addresses:0, fetches:0, webBytes:0, localMs:0 }
}

// A container that dies with the fault: the process is gone, so nothing reopens or flushes what it wrote.
const mortal = store => {
  let dead=false
  return { ...store,
    open:()=>{ if(dead) throw new Error('writer_held'); return store.open() },
    append:async batch=>{
      try { return await store.append(batch) } catch(error) { dead=true; store.crash(); throw error }
    },
    close:()=>{ if(!dead) store.close() } }
}

test('two transactions never see the same state', async () => {
  const {journal}=fresh()
  await write(journal, [runOpened()])
  const seen=[]
  const next = () => journal.transact(view=>{
    const count=view.run('run_1').steers.length
    seen.push(count)
    return { entries:[head({type:'steered', text:'text_'+count, applied:'held'})], changes:[], value:count }
  }, {flush:true})
  assert.deepEqual(await Promise.all([next(), next(), next()]), [0,1,2])
  assert.deepEqual(seen, [0,1,2])
  const boom=new Error('boom'), before=journal.view.run('run_1').seq
  await assert.rejects(journal.transact(()=>{ throw boom }, {flush:true}), e=>e===boom)
  assert.equal(journal.view.run('run_1').seq, before)
  await journal.close()
})

test("an owner's transaction goes before those that wait", async () => {
  const {journal}=fresh()
  const order=[]
  const note = (name, lane) => journal.transact(()=>{ order.push(name); return {entries:[], changes:[]} }, {lane, flush:false})
  let rest
  // Queued from inside the first, so that all four wait while it is in hand.
  await journal.transact(()=>{
    order.push('first')
    rest=[note('background','background'), note('usual','usual'), note('owner','owner'), note('owner2','owner')]
    return {}
  })
  await Promise.all(rest)
  assert.deepEqual(order, ['first','owner','owner2','usual','background'])
  await journal.close()
})

test('a failed append applies nothing', async () => {
  const {store, journal}=fresh()
  store.fault({at:1, when:'before'})
  await assert.rejects(effect[0](journal), /not_stored/)
  assert.equal(journal.view.run('run_1'), null)
  assert.equal(journal.view.text('text_in'), null)
  assert.equal(journal.view.epoch(), null)
  await effect[0](journal)
  assert.equal(journal.view.run('run_1').state, 'running')
  await journal.close()
})

test('an append that was stored and whose answer was lost is found again and applied once', async () => {
  for(const when of ['after-entries','after-flush']){
    const {store, journal}=fresh()
    store.fault({at:1, when})
    assert.equal(await effect[0](journal), 'ok')
    assert.deepEqual(journal.view.run('run_1').operations, ['op_1'])
    assert.equal(journal.after('run_1', 0).length, 4)
    assert.equal(JSON.parse(picture(store))[0].length, 4)
    await journal.close()
  }
})

test('a crash at every append point leaves the state before or after it and nothing between', async () => {
  // The state after each append of a run with no fault: the only states a crash may leave.
  const clean=fresh(), states=[picture(clean.store)]
  for(const step of effect){ await step(clean.journal); states.push(picture(clean.store)) }
  for(let at=1; at<=effect.length; at++){
    for(const when of ['before','after-entries','after-flush','lost-unflushed']){
      const clock=clockAt(0), store=createStore({clock})
      store.fault({at, when})
      const journal=open(mortal(store), clock)
      let failed=false
      for(const step of effect.slice(0,at)) await step(journal).catch(()=>{ failed=true })
      assert.equal(failed, when!=='lost-unflushed', when+' '+at)
      store.crash()
      const expected=states[when==='after-flush' ? at : at-1]
      assert.equal(picture(store), expected, when+' '+at)
      const again=open(store, clock)
      assert.equal(again.view.run('run_1')===null, expected===states[0])
      await again.close()
    }
  }
})

test('a row and its entry commit together, and a store with two halves shows the gap', async () => {
  const whole=fresh()
  await effect[0](whole.journal)
  whole.store.fault({at:1, when:'before'})
  await assert.rejects(effect[1](whole.journal), /not_stored/)
  assert.equal(whole.journal.view.row('notes','note-1'), null)
  assert.deepEqual(whole.journal.view.intents('op_1'), [])
  await effect[1](whole.journal)
  assert.equal(whole.journal.view.row('notes','note-1').operation, 'op_1')
  assert.equal(whole.journal.view.intents('op_1').length, 1)
  await whole.journal.close()

  const halves=fresh()
  await effect[0](halves.journal)
  halves.store.fault({at:1, when:'after-changes'})
  await assert.rejects(effect[1](halves.journal), /not_stored/)
  assert.equal(halves.journal.view.row('notes','note-1').operation, 'op_1')
  assert.deepEqual(halves.journal.view.intents('op_1'), [])
  await halves.journal.close()
})

test('a second writer is refused', async () => {
  const {store, journal}=fresh()
  assert.throws(()=>open(store), /writer_held/)
  assert.throws(()=>store.open(), /writer_held/)
  await journal.close()
  await open(store).close()
})

test('a reasoning-only turn makes two flushed appends', async t => {
  const {store, journal}=fresh()
  await write(journal, [runOpened({kind:'turn'}), reserved({action:'luma.ask'}), limitReserved(), stepOpened(), learn(),
    callIntended()], [textRow('text_in','{"text":"hi"}')])
  await write(journal, [callSettled(), settledEffect(), limitSettled({},zero()), stateEntry(0,'running','done'),
    stateEntry('run','running','done')], [textRow('text_reply','hello')], {flush:false})
  const counts=store.counts()
  assert.equal(counts.appends, 2)
  // The second append asked for none, and holds an entry that must be flushed.
  assert.equal(counts.flushes, 2)
  assert.equal(journal.view.run('run_1').learn, false)
  t.diagnostic('reasoning-only turn: '+JSON.stringify(counts))
  await journal.close()

  const command=fresh()
  for(const step of effect) await step(command.journal)
  t.diagnostic('command: '+JSON.stringify(command.store.counts()))
  await command.journal.close()
})

test('progress is never flushed', async () => {
  const {store, journal}=fresh()
  await write(journal, [runOpened()])
  const before=store.counts().flushes
  await write(journal, [head({type:'event', name:'progress', value:{text:'half'}})], [], {flush:true})
  assert.equal(store.counts().flushes, before)
  store.crash()
  const reader=store.open()
  assert.deepEqual(reader.entries.map(e=>e.type), ['run.opened'])
  store.close()
})

test('an unknown field, a key, a capability or a label outside its two bodies is refused', async () => {
  const {store, journal}=fresh()
  await write(journal, [runOpened()])
  const appends=store.counts().appends
  const bad=[
    reserved({note:'free text'}), reserved({key:'k'}), reserved({capability:'c'}), reserved({label:'mine'}),
    reserved({seq:1}), reserved({requester:{...actorRef, label:'mine'}}),
    reserved({target:{...target, title:'x'}}), reserved({admission:{...admission, channel:{}}}),
    callIntended({route:{...route, secret:'s'}}), callSettled({usage:{...usage, note:'x'}}),
    settledEffect({}), head({type:'draft.staged', draft:'draft_1', target, base:1, patch:'text_p', patchDigest:'p',
      author:{...author, label:'mine'}, expires:9}),
    head({type:'event', name:'progress', value:{capability:'c'}}),
    head({type:'setting', name:'connections', value:{key:'k'}}),
    head({type:'no.such'})
  ]
  bad[10]=head({type:'effect.settled', receipt:receipt({text:'x'})})
  for(const entry of bad) await assert.rejects(write(journal, [entry]), /invalid_entry/, JSON.stringify(entry))
  await assert.rejects(write(journal, [reserved({minted:undefined})]), /invalid_entry/)
  await assert.rejects(write(journal, [], [{table:'secrets', id:'x', value:{}}]), /invalid_change/)
  await assert.rejects(write(journal, [], [noteRow('note-1',{label:'mine'})]), /invalid_change/)
  assert.equal(store.counts().appends, appends)
  // The two bodies that hold a label.
  await write(journal, [head({type:'connection', record:connection()}), launchIntended({label:'mine'})])
  assert.equal(journal.view.connection('conn_a').label, 'mine')
  assert.equal(journal.view.launch('op_launch').label, 'mine')
  await journal.close()
})

function connection () {
  return { v:1, id:'conn_a', account:'acct-1', confirmedBy:'acct-1', constellation:'c-1', door:'local', device:'none',
    label:'mine', reportedName:'agent', scopes:[{scope:'status', targets:'none', providers:'none', universes:'none',
      automations:'none', actions:['luma.status']}], registryRevision:1, grantRevision:2, limits:{},
    switches:{version:1, reasoning_start:'press', task_and_workflow_start:'press', device_action:'press',
      own_note_save:'press', web_address:'press'},
    approved:{by:'acct-1', at:1, surface:'app'}, lastUse:null, base:'active', holds:[{kind:'pause', by:'owner', at:2}] }
}
function launch () {
  return { v:1, operation:'op_launch', run:'run_1', step:0, machine:'m-1', provider:'synthetic', connection:'p-1', action:'tasks.run',
    version:1, target:{kind:'machine', id:'m-1', revision:null}, digest:'d', requester:actorRef, actor:actorRef,
    workspace:'ws-1', goal:'text_goal', continuity:null, inputs:[{id:'note-1', revision:1, sha:'s', name:'n', text:'text_i'}],
    model:'m', effort:null, mode:'default', permission:'ask', routeRevision:1,
    budget:{calls:1, wallMs:10, outputBytes:10, hold:'soft'}, epoch:1, deadline:99, lostContactMs:35000,
    needsApprover:false, approver:null, bridge:'none', resultTo:{chat:'chat_1', turn:null} }
}
function launchIntended (x={}) { return head({type:'launch.intended', launch:launch(), attempt:1, label:null, ...x}, {step:0}) }

test('an entry of the previous contract version is read', async () => {
  const clock=clockAt(0), store=createStore({clock})
  store.open()
  await store.append({entries:[{v:0, seq:1, at:1, ...runOpened()}], changes:[], flush:true})
  store.close()
  const journal=open(store, clock)
  assert.equal(journal.view.run('run_1').state, 'running')
  await write(journal, [reserved()])
  assert.deepEqual(journal.after('run_1', 0).map(e=>[e.v, e.seq]), [[0,1],[1,2]])
  await journal.close()
  store.open()
  await store.append({entries:[{v:7, seq:3, at:3, ...runOpened({run:'run_2'})}], changes:[], flush:true})
  store.close()
  assert.throws(()=>open(store, clock), /unknown_version/)
  // A refused open leaves no writer behind.
  store.open(); store.close()
})

test('text can be dropped without touching its entry', async () => {
  const {journal}=fresh()
  await effect[0](journal)
  const entries=journal.after('run_1', 0), row=journal.view.text('text_in')
  await write(journal, [], [{table:'texts', id:'text_in', value:{...row, text:null}}])
  assert.deepEqual(journal.after('run_1', 0), entries)
  assert.deepEqual(journal.view.text('text_in'), {...row, text:null})
  await journal.close()
})

test('the input of an operation is read back after a restart', async () => {
  const {store, clock, journal}=fresh()
  await effect[0](journal)
  store.crash()
  const again=open(store, clock)
  assert.equal(again.view.text(again.view.operation('op_1').input).text, '{"draft":"d"}')
  await again.close()
})

test('only a state entry moves a state', async () => {
  const {journal}=fresh()
  await effect[0](journal)
  await effect[1](journal)
  await write(journal, [settledEffect(), limitSettled({},zero())])
  assert.equal(journal.view.run('run_1').state, 'running')
  assert.equal(journal.view.steps('run_1')[0].state, 'running')
  await assert.rejects(write(journal, [stateEntry('run','waiting','running')]), /invalid_entry/)
  await write(journal, [stateEntry(0,'running','done'), stateEntry('run','running','done')])
  assert.equal(journal.view.run('run_1').state, 'done')
  await assert.rejects(write(journal, [stateEntry('run','done','running')]), /invalid_entry/)
  await assert.rejects(write(journal, [stateEntry(0,'done','failed')]), /invalid_entry/)
  // A read step opened with its read starts in the outcome of that receipt.
  await write(journal, [runOpened({run:'run_2'}), stepOpened({run:'run_2'}),
    head({type:'read', receipt:receipt({id:'rcpt_r', run:'run_2', outcome:'blocked'}), data:null}, {run:'run_2', step:0})])
  assert.equal(journal.view.steps('run_2')[0].state, 'blocked')
  assert.equal(journal.view.run('run_2').state, 'running')
  await journal.close()
})

test('cursors return the same events twice', async () => {
  const {journal}=fresh()
  await effect[0](journal)
  const first=journal.after('run_1', 1)
  assert.deepEqual(first.map(e=>e.seq), [2,3,4])
  first[0].type='changed by the reader'
  assert.deepEqual(journal.after('run_1', 1).map(e=>e.type), ['operation.reserved','limit.reserved','step.opened'])
  const abort=new AbortController()
  const next=journal.changed('run_1'), other=journal.changed('run_9', abort.signal)
  await effect[1](journal)
  await next
  assert.equal(journal.after('run_1', 4).length, 1)
  abort.abort()
  await assert.rejects(other)
  await journal.close()
})

test('a step lists its input revision, machine, approval, operation, attempt and receipt', async () => {
  const {journal}=fresh()
  await write(journal, [runOpened(), reserved(), {...stepOpened(), inputRevision:7}])
  await write(journal, [raised()])
  assert.equal(journal.view.steps('run_1')[0].approval, null)
  await write(journal, [answered(), callIntended({attempt:2}), intended()])
  await write(journal, [settledEffect()])
  const [step]=journal.view.steps('run_1')
  assert.deepEqual({inputRevision:step.inputRevision, machine:step.machine, approval:step.approval, operation:step.operation,
    attempt:step.attempt, receipt:step.receipt.id},
    {inputRevision:7, machine:'m-0', approval:'card-d', operation:'op_1', attempt:2, receipt:'rcpt_1'})
  await journal.close()
})

const fields = (value, names, what) => assert.deepEqual(Object.keys(value).sort(), names.split(' ').sort(), what)

test('each function of the view answers the fields of the contract and no other', async () => {
  const {journal}=fresh(), view=journal.view
  for(const [name,args] of Object.entries({run:['x'], call:['x'], draft:['x'], handoff:['x'], launch:['x'], receipt:['x'],
    operation:['x'], runByOperation:['x'], chat:['x'], connection:['x'], setting:['x'], text:['x'], row:['notes','x'],
    answered:['x',['save']], epoch:[]})) assert.equal(view[name](...args), null, name)
  for(const [name,args] of Object.entries({rows:['notes'], steps:['x'], receipts:['x'], openByDigest:['a','d'], drafts:['a'],
    waiting:[{}], unsettled:[], reservations:['x'], commit:['x'], saves:['x'], intents:['x'], running:[null], connections:[],
    recent:[null,null]})) assert.deepEqual(view[name](...args), [], name)
  assert.deepEqual(view.decline('m-1','dd',10), {until:null, recent:0})
  assert.deepEqual(view.used(null, 0), {settled:zero(), open:zero()})

  await write(journal, [runOpened(), reserved(), limitReserved(), stepOpened(), callIntended()],
    [textRow('text_in','{}'), noteRow('note-1')])
  await write(journal, [raised(), launchIntended(), head({type:'draft.staged', draft:'draft_1', target, base:1, patch:'text_p',
    patchDigest:'p', author, expires:9}), head({type:'steered', text:'text_s', applied:'next'}),
    head({type:'connection', record:connection()}), head({type:'setting', name:'connections', value:true}),
    head({type:'declined', decline:'dd', machine:'m-1', until:500}), intended(),
    reserved({operation:'op_save', action:'notes.save', target:{kind:'draft', id:'draft_1', revision:null}, commit:'op_1'})])

  const run=view.run('run_1')
  fields(run, 'id operation chat turn kind parent contract registry asked deadline automation draftedBy about requester workspace account epoch at state reason paused pausedBy stop confirmed learn restrictedTo addresses operations calls launches handoffs children steers openedSeq seq')
  assert.deepEqual([run.operation, run.calls, run.launches, run.handoffs, run.operations, run.learn, run.paused],
    ['op_1', ['call_1'], ['op_launch'], ['hand_1'], ['op_1','op_save'], true, false])
  fields(run.steers[0], 'text applied at seq')
  assert.deepEqual(view.runByOperation('op_save'), run)
  fields(view.steps('run_1')[0], 'index action title required machine provider inputRevision operation state reason approval attempt receipt data at seq')
  fields(view.call('call_1'), 'call run step operation at seq purpose route parts transportBytes caps attempt price settled')
  fields(view.launch('op_launch'), 'launch run step operation at seq attempt label price settled withdrawn')
  fields(view.running(null)[0], 'run operation step actor chat at')
  assert.equal(view.running('machine:m-1').length, 1)
  assert.equal(view.running('connection:conn_b').length, 0)
  fields(view.used(null,0).open, Object.keys(zero()).join(' '))
  assert.equal(view.used('connection:conn_a',0).open.calls, 2)
  fields(view.reservations('op_1')[0], 'reservation actor parent run at '+Object.keys(zero()).join(' '))
  const opFields='action version target digest input chat origin keySha minted separateFrom deadline base commit admission operation run step at requester workspace account delivered'
  for(const row of [view.operation('op_1'), view.openByDigest('connection:conn_a','d1')[0], view.commit('op_1')[0],
    view.saves('draft_1')[0], view.recent(null,null)[0]]) fields(row, opFields)
  fields(view.draft('draft_1'), 'draft target base patch patchDigest author expires operation requester closed')
  assert.deepEqual(view.drafts('connection:conn_a'), [view.draft('draft_1')])
  const handoffFields='id class run step operation reason target expires control digest card pinned candidates decline prompt private answerers state by at seq answeredAt decision surface proofClass choice text'
  fields(view.handoff('hand_1'), handoffFields)
  for(const filter of [{}, {run:'run_1'}, {operation:'op_1'}, {connection:'conn_a'}, {target:{kind:'note', id:'note-1'}}])
    assert.equal(view.waiting(filter).length, 1, JSON.stringify(filter))
  assert.equal(view.waiting({run:'run_2'}).length, 0)
  fields(view.intents('op_1')[0], 'type at body settled')
  fields(view.decline('m-1','dd',10), 'until recent')
  assert.deepEqual(view.decline('m-1','dd',10), {until:500, recent:1})
  fields(view.chat('chat_1'), 'rows runs revision')
  assert.deepEqual([view.chat('chat_1').rows, view.chat('chat_1').runs], [[], ['run_1']])
  assert.equal(view.setting('connections'), true)
  assert.equal(view.connections().length, 1)
  assert.equal(view.rows('notes').length, 1)
  assert.equal(view.epoch(), 1)

  await write(journal, [answered(), callSettled(), settledEffect(), limitSettled(), head({type:'draft.closed', draft:'draft_1', how:'saved'}),
    head({type:'delivered'}), head({type:'paused', by:ownerRef}), head({type:'stop.asked', by:ownerRef}),
    head({type:'stop.confirmed', by:'executor'}), head({type:'withdrawn', launch:'op_launch', reason:'stopped'})])
  fields(view.handoff('hand_1'), handoffFields)
  assert.deepEqual([view.handoff('hand_1').state, view.handoff('hand_1').by], ['answered', ownerRef])
  assert.equal(view.answered('op_1',['approval']).id, 'hand_1')
  fields(view.call('call_1').settled, 'at outcome kept usage reply partial')
  fields(view.launch('op_launch').withdrawn, 'at reason')
  assert.deepEqual(view.intents('op_1').map(i=>i.settled), [true,true,true])
  assert.equal(view.draft('draft_1').closed, 'saved')
  assert.deepEqual(view.drafts('connection:conn_a'), [])
  assert.equal(view.operation('op_1').delivered, true)
  assert.deepEqual(view.receipts('run_1'), [view.receipt('rcpt_1')])
  assert.equal(view.used(null,0).settled.calls, 2)
  assert.equal(view.used(null,0).open.calls, 0)
  const after=view.run('run_1')
  fields(after.stop, 'by at'); fields(after.confirmed, 'by at')
  assert.equal(after.paused, true)

  await write(journal, [launchIntended({operation:'op_1'}), head({type:'launch.settled',
    receipt:receipt({id:'rcpt_l', outcome:'reported'}), report:null, files:[], usage:null}, {step:0})])
  fields(view.launch('op_launch').settled, 'at receipt report files usage')
  await journal.close()
})

test("an operation's open intents and its answered card are found after a restart", async () => {
  const {store, clock, journal}=fresh()
  await write(journal, [runOpened(), reserved(), stepOpened(), raised()])
  await write(journal, [answered(), intended(), raised({}, {handoff:'hand_2', class:'approval', target:{kind:'address', id:'a1', revision:null},
    card:'text_card2', digest:'card-2'})], [textRow('text_card2', JSON.stringify({addresses:['https://example.test/a']}))])
  await write(journal, [answered({}, {handoff:'hand_2', digest:'card-2'})])
  store.crash()
  const again=open(store, clock)
  assert.deepEqual(again.view.intents('op_1').map(i=>[i.type, i.settled]), [['effect.intended', false]])
  assert.equal(again.view.answered('op_1', ['approval']).id, 'hand_2')
  assert.equal(again.view.answered('op_1', ['save']), null)
  assert.deepEqual(again.view.run('run_1').addresses, ['https://example.test/a'])
  await again.close()
})

test('a second writer on the store closes the old journal', async () => {
  const clock=clockAt(0), store=createStore({clock})
  let taken=false
  // The other writer takes the store between the close and the open of the old journal.
  const contested={ ...store, close:()=>{ store.close(); if(!taken){ taken=true; store.open() } } }
  const journal=open(contested, clock)
  store.fault({at:1, when:'before'})
  await assert.rejects(write(journal, [runOpened()]), /writer_held/)
  let ran=false
  await assert.rejects(journal.transact(()=>{ ran=true; return {} }, {flush:true}), /writer_held/)
  assert.equal(ran, false)
  assert.equal(store.counts().appends, 0)
})

// The caps of Contract N, whole.
const caps = {connections:10, callsPerMinute:{local:60,paired:20,hosted:20,allLocal:120}, runs:{each:2,all:2}, held:{each:2,all:4},
  openCards:{each:3,all:10}, raisesPerDay:30, asksPerDay:50, drafts:{open:20,bytes:2097152,days:7},
  web:{fetches:200,bytes:52428800,addresses:30}, localOnly:{dayMs:600000,askMs:60000},
  dispatch:{calls:8,wallMs:600000,outputBytes:262144}, waitMs:{usual:20000,most:25000}, call:{bytes:16384,large:65536},
  line:262144, channels:{all:16,label:4}, helloMs:5000, cardMs:86400000, deviceCardMs:900000, declineMs:86400000,
  declinesToPause:3, keyDays:30, activityDays:90, page:20000, inline:2000, reportBytes:24000, turnCalls:6, childDepth:2,
  childFanOut:4, clockSkewMs:60000, lostContactMs:35000, pollMs:1000}

test('a connection is recorded with the caps of Contract N', async () => {
  const {journal}=fresh()
  await write(journal, [head({type:'connection', record:{...connection(), limits:caps}})])
  assert.deepEqual(journal.view.connection('conn_a').limits, caps)
  for(const limits of [{...caps, note:'x'}, {...caps, channels:{all:16, label:'mine'}}, {...caps, runs:{each:2, more:1}}])
    await assert.rejects(write(journal, [head({type:'connection', record:{...connection(), limits}})]), /invalid_entry/)
  await journal.close()
})

test('a decline is counted while it lasts, whatever its digest', async () => {
  const {journal}=fresh()
  const declined = (decline, machine, until) => head({type:'declined', decline, machine, until})
  await write(journal, [declined('a','m-1',50), declined('b','m-1',500), declined('c','m-1',600), declined('d','m-2',600)])
  assert.deepEqual(journal.view.decline('m-1','b',100), {until:500, recent:2})
  assert.deepEqual(journal.view.decline('m-1','a',100), {until:null, recent:2})
  await journal.close()
})

test('only the card of an address that was approved names a pressed address', async () => {
  const {journal}=fresh()
  const card = address => JSON.stringify({addresses:[address]})
  await write(journal, [runOpened(), reserved(), stepOpened(),
    raised({}, {target:{kind:'machine', id:'m-1', revision:null}})], [textRow('text_card', card('https://example.test/device'))])
  await write(journal, [answered()])
  assert.deepEqual(journal.view.run('run_1').addresses, [])
  await journal.close()
})

test('an append in flight at a crash does not land under the next writer', async () => {
  for(const slow of ['latencyMs','flushMs']){
    const waiting=[]
    const clock={ now:()=>1, sleep:()=>new Promise(resolve=>waiting.push(resolve)) }
    const store=createStore({clock, [slow]:5})
    store.open()
    const late=store.append({entries:[{seq:1}], changes:[], flush:true})
    store.crash()
    store.open()
    for(const release of waiting) release()
    await assert.rejects(late, /closed/, slow)
    store.close()
    assert.deepEqual(store.open().entries, [], slow)
    assert.equal(store.counts().flushes, 0, slow)
  }
})

test('a rows-only append that lost its answer is found by the last change of each row', async () => {
  const {store, journal}=fresh()
  store.fault({at:1, when:'after-flush'})
  assert.equal(await write(journal, [], [noteRow('note-1'), noteRow('note-1',{revision:2})]), 'ok')
  assert.equal(journal.view.row('notes','note-1').revision, 2)
  await journal.close()
})

test('a row revision is a whole number from 1', async () => {
  const {journal}=fresh()
  for(const revision of [0, 1.5, '1', null])
    await assert.rejects(write(journal, [], [noteRow('note-1',{revision})]), /invalid_change/, String(revision))
  await journal.close()
})

const switches = () => connection().switches

test('switches are recorded whole, on a connection and in an admission', async () => {
  const {journal}=fresh()
  const record = value => head({type:'connection', record:{...connection(), switches:value}})
  const admitted = value => reserved({admission:{...admission, switches:value}})
  await write(journal, [record(switches()), runOpened(), admitted(switches())])
  assert.deepEqual(journal.view.operation('op_1').admission.switches, switches())
  const {web_address, ...short}=switches()
  for(const value of [short, {...switches(), standing:'press'}, {}])
    for(const entry of [record(value), admitted(value)])
      await assert.rejects(write(journal, [entry]), /invalid_entry/, JSON.stringify(value))
  await journal.close()
})

test('the forms of an approver, an activity row, a usage row and a pinned route are recorded whole', async () => {
  const {journal}=fresh()
  const approver={kind:'coordinator', id:'m-0', surface:'app', proofClass:'os-prompt', card:'hand_1', digest:'card-d', at:3}
  const row={connection:'conn_a', action:'web.read', target:'addr_a', state:'done', receipt:'rcpt_1', route:'direct', count:1,
    address:{domain:'example.test', digest:'d', length:20}}
  const usageRow={requester:actorRef, run:'run_1', call:'call_1', kind:'turn', input:1, cacheRead:0, cacheWrite:0, output:1, reasoning:0,
    source:'provider', price:'unpriced'}
  await write(journal, [runOpened(), intended({approver}), head({type:'activity', kind:'effect', row}), head({type:'activity', kind:'usage', row:usageRow}),
    raised({}, {pinned:[{kind:'route', id:'route_1', revision:1, sha:null}]})])
  assert.equal(journal.after('run_1', 0).length, 5)
  await journal.close()
})

test('a reservation counts for its actor, whoever stands in the head', async () => {
  const {journal}=fresh()
  await write(journal, [runOpened(), limitReserved({requester:ownerRef}),
    limitReserved({reservation:'resv_2', actor:'coordinator:m-0'})])
  const {view}=journal
  for(const key of ['connection:conn_a', 'machine:m-1', null]){
    assert.deepEqual(view.running(key).map(r=>r.actor), ['connection:conn_a'], String(key))
    assert.equal(view.used(key, 0).open.calls, 2, String(key))
  }
  assert.equal(view.used('coordinator:m-0', 0).open.calls, 2)
  assert.deepEqual(view.running('machine:m-0'), [])
  await journal.close()
})

// Every entry of Contract J with every form whole, and the paths that may hold null: where Contract J or the contract
// of the form writes it, and where a contract gives the value none (a command has no turn, a step no provider).
function samples () {
  const full = receipt({approver:{kind:'coordinator', id:'m-0', surface:'app', proofClass:'os-prompt', card:'hand_1', digest:'c', at:3}})
  const inReceipt = ['receipt.run','receipt.step','receipt.proof','receipt.revision','receipt.evidence','receipt.approver','receipt.target.revision']
  const usageRow = {requester:actorRef, run:'run_1', call:'call_1', kind:'turn', input:1, cacheRead:0, cacheWrite:0, output:1, reasoning:0,
    source:'provider', price:'unpriced'}
  const activityRow = {connection:'conn_a', action:'web.read', target:'addr_a', state:'done', receipt:'rcpt_1', route:'direct',
    count:1, address:{domain:'example.test', digest:'d', length:20}}
  return [
    [runOpened({automation:{id:'auto_1', revision:1, digest:'d', steps:'text_s'}, draftedBy:author}),
      ['turn','parent','deadline','automation','draftedBy']],
    [reserved({admission:{...admission, switches:switches()}}),
      ['chat','keySha','separateFrom','deadline','base','commit','target.revision','admission.switches']],
    [stepOpened(), ['machine','provider','inputRevision']],
    [callIntended(), ['route.effort']],
    [callSettled(), ['reply']],
    [head({type:'draft.staged', draft:'draft_1', target, base:1, patch:'text_p', patchDigest:'p', author, expires:9}),
      ['base','target.revision']],
    [head({type:'draft.closed', draft:'draft_1', how:'saved'}), []],
    [raised(), ['reason','candidates','decline','prompt','target.revision','pinned.0.revision']],
    [answered({}, {choice:'x', text:'text_a'}), ['choice','text']],
    [head({type:'handoff.closed', handoff:'hand_1', how:'expired'}), []],
    [intended({draft:'draft_1', approver:full.approver}), ['draft','approver','target.revision']],
    [head({type:'effect.settled', receipt:full}), inReceipt],
    [launchIntended({label:'mine'}), ['label','launch.continuity','launch.effort','launch.approver','launch.resultTo.turn','launch.target.revision']],
    [head({type:'launch.settled', receipt:full, report:'text_r', files:[{name:'n', bytes:1, sha:'s'}], usage}),
      [...inReceipt, 'report','usage']],
    [head({type:'withdrawn', launch:'op_launch', reason:'stopped'}), ['launch']],
    [head({type:'stop.asked', by:ownerRef}), []],
    [head({type:'stop.confirmed', by:'executor'}), []],
    [head({type:'steered', text:'text_s', applied:'next'}), []],
    [head({type:'paused', by:ownerRef}), []],
    [head({type:'continued', by:ownerRef}), []],
    // A state entry belongs to a run, which the moves are checked against.
    [stateEntry('run','running','done', {step:0}), ['reason'], ['run']],
    [limitReserved({parent:'resv_0', money:1}), ['parent','money']],
    [limitSettled({}, zero()), ['used','used.money']],
    [head({type:'read', receipt:full, data:'text_d'}), [...inReceipt, 'data']],
    [head({type:'delivered'}), []],
    [head({type:'declined', decline:'dd', machine:'m-1', until:5}), []],
    [head({type:'connection', record:{...connection(), limits:{runs:{each:2, all:2}}}}), ['record.approved','record.lastUse']],
    [head({type:'setting', name:'connections', value:true}), ['value']],
    [head({type:'activity', kind:'effect', row:activityRow}), ['row.address']],
    [head({type:'activity', kind:'usage', row:usageRow}), []],
    [head({type:'event', name:'learn', value:false}), ['value']]
  ]
}
function paths (value, at=[]) {
  if(value===null || typeof value!=='object') return []
  return Object.keys(value).flatMap(key=>[[...at,key], ...paths(value[key], [...at,key])])
}

test('every field of every entry takes null only where its contract has one', async () => {
  const wrong=[]
  for(const [sample, nullable, never=[]] of samples()){
    const allowed=new Set([...nullable, 'run','step','operation'].filter(path=>!never.includes(path)))
    // The whole form is taken before any field of it is emptied.
    for(const path of [null, ...paths(sample)]){
      const entry=structuredClone(sample)
      if(path) path.slice(0,-1).reduce((row,key)=>row[key], entry)[path.at(-1)]=null
      const {journal}=fresh()
      if(sample.type!=='run.opened') await write(journal, [runOpened()])
      const taken=await write(journal, [entry]).then(()=>true, ()=>false)
      const name=path?.join('.') ?? '(whole)'
      if(taken!==(!path || allowed.has(name))) wrong.push(sample.type+' '+name+(taken ? ' taken' : ' refused'))
      await journal.close()
    }
  }
  assert.deepEqual(wrong, [])
})

test('a paused run says who paused it, until it is continued', async () => {
  const {journal}=fresh()
  const by = who => head({type:'paused', by:who})
  await write(journal, [runOpened()])
  assert.equal(journal.view.run('run_1').pausedBy, null)
  await write(journal, [by(actorRef)])
  await write(journal, [by(ownerRef)])
  assert.deepEqual(journal.view.run('run_1').pausedBy, ownerRef)
  await write(journal, [head({type:'continued', by:ownerRef})])
  assert.deepEqual([journal.view.run('run_1').paused, journal.view.run('run_1').pausedBy], [false, null])
  await journal.close()
})

test('the revision of a chat is that of its newest run or steer', async () => {
  const {store, clock, journal}=fresh()
  await write(journal, [], [{table:'chats', id:'chat_2', value:item('chat_2', {kind:'chat', body:{rows:[]}})}])
  assert.equal(journal.view.chat('chat_2').revision, 0)
  await write(journal, [runOpened()])
  await write(journal, [reserved()])
  assert.equal(journal.view.chat('chat_1').revision, 1)
  await write(journal, [head({type:'steered', text:'text_s', applied:'held'})])
  assert.equal(journal.view.chat('chat_1').revision, 3)
  await write(journal, [runOpened({run:'run_2'})])
  assert.equal(journal.view.chat('chat_1').revision, 4)
  await journal.close()
  const again=open(store, clock)
  assert.equal(again.view.chat('chat_1').revision, 4)
  await again.close()
})

test('activity lists every activity entry, oldest first, with its row as journalled', async () => {
  const {journal}=fresh()
  assert.deepEqual(journal.view.activity(), [])
  const row={connection:'none', action:'luma.status', target:'none', state:'denied', receipt:'none', route:'direct', count:1, address:null}
  const usageRow={requester:actorRef, run:'run_1', call:'call_1', kind:'turn', input:1, cacheRead:0, cacheWrite:0, output:1, reasoning:0,
    source:'provider', price:'unpriced'}
  const activity = (kind, value, x) => head({type:'activity', kind, row:value}, x)
  await write(journal, [runOpened()])
  await write(journal, [activity('refused', row, {run:null}), activity('effect', row), activity('read', row), activity('usage', usageRow)])
  const listed=journal.view.activity()
  assert.deepEqual(listed.map(a=>[a.seq, a.kind, a.run]), [[2,'refused',null], [3,'effect','run_1'], [4,'read','run_1'], [5,'usage','run_1']])
  fields(listed[0], 'seq at kind run row')
  assert.deepEqual([listed[0].row, listed[3].row], [row, usageRow])
  for(const bad of [activity('other', row), activity('usage', row), activity('effect', usageRow),
    head({type:'activity', row})]) await assert.rejects(write(journal, [bad]), /invalid_entry/, JSON.stringify(bad))
  await journal.close()
})

test('a run, its steers, steps, calls and handoffs say where they stand in the journal', async () => {
  const {journal}=fresh()
  await write(journal, [runOpened(), reserved()])
  await write(journal, [stepOpened(), callIntended(), raised(), head({type:'steered', text:'text_s', applied:'next'})])
  await write(journal, [answered()])
  await write(journal, [launchIntended()])
  const {view}=journal
  assert.equal(view.launch('op_launch').seq, 8)
  assert.deepEqual([view.run('run_1').openedSeq, view.run('run_1').seq], [1, 8])
  assert.deepEqual([view.steps('run_1')[0].seq, view.call('call_1').seq, view.handoff('hand_1').seq,
    view.run('run_1').steers[0].seq], [3, 4, 5, 6])
  assert.equal(view.answered('op_1', ['approval']).seq, 5)
  await journal.close()
})

test('a run is restricted to the machines that every one of its calls may reach', async () => {
  const {store, clock, journal}=fresh()
  const call = (key, restrictedTo) => callIntended({call:key, restrictedTo})
  await write(journal, [runOpened()])
  assert.equal(journal.view.run('run_1').restrictedTo, 'none')
  await write(journal, [call('call_1','none')])
  assert.equal(journal.view.run('run_1').restrictedTo, 'none')
  await write(journal, [call('call_2',['m-1','m-2'])])
  await write(journal, [call('call_3','none')])
  await write(journal, [call('call_4',['m-2','m-3'])])
  assert.deepEqual(journal.view.run('run_1').restrictedTo, ['m-2'])
  await write(journal, [call('call_5',['m-1'])])
  assert.deepEqual(journal.view.run('run_1').restrictedTo, [])
  const {restrictedTo, ...without}=callIntended({call:'call_6'})
  for(const bad of [without, call('call_6', null), call('call_6', 'm-1'), call('call_6', [1,null])])
    await assert.rejects(write(journal, [bad]), /invalid_entry/, JSON.stringify(bad.restrictedTo))
  await journal.close()
  const again=open(store, clock)
  assert.deepEqual(again.view.run('run_1').restrictedTo, [])
  await again.close()
})

test('the simulated store passes the conformance tests of a container', async () => {
  await conformance(()=>createStore({clock:clockAt(0)}))
})

// The rows of the four tables of Contract 4G, as plain data.
const four = () => ({
  edits:{ id:'op_edit', n:1, workspace:'ws-1', account:'acct-1', device:'none', kind:'note', item:'note-1', base:null,
    digest:'d', outcome:'applied', revision:1, held:null, at:5 },
  replicas:{ id:'device-1', workspace:'ws-1', account:'acct-1', publicKey:'public-1', via:'relay', cursor:0, keyVersion:1,
    envelope:{ recipient:'public-1', keyVersion:1, ephemeral:'ephemeral-1', box:'box-1' }, state:'active' },
  uploads:{ id:'upload-1', workspace:'ws-1', account:'acct-1', device:'device-1', note:'note-1', file:'media-1',
    name:'synthetic.webm', mime:'audio/webm', size:10, raw:'r', pieces:2, got:['r0', null], state:'open', reason:null,
    anchor:null },
  held:{ id:'op_held', workspace:'ws-1', account:'acct-1', item:'note-1', base:1,
    change:{ op:'edit', fields:{ text:'synthetic' } }, on:{ text:'before' }, device:'device-1', at:6, closed:null }
})
const nullable = { edits:['base','held'], replicas:[], uploads:['reason','anchor'], held:['base','on','closed'] }

test('a row of edits, replicas, uploads and held is taken, and one with a missing or a wrong field is refused with its place', async () => {
  const {journal}=fresh()
  assert.deepEqual(tableNames.slice(-4), ['edits','replicas','uploads','held'])
  const rows=four()
  await write(journal, [], Object.entries(rows).map(([table,value])=>({table, id:value.id, value})))
  for(const [table,value] of Object.entries(rows)) assert.deepEqual(journal.view.row(table, value.id), value, table)

  const refusedAt = async (table, value, at, id=rows[table].id) => assert.rejects(
    write(journal, [], [{table, id, value}]), error => error.code==='invalid_change' && error.at===at, table+' '+at)
  for(const [table,value] of Object.entries(rows)){
    for(const key of Object.keys(value)){
      const {[key]:gone, ...rest}=value
      await refusedAt(table, rest, 'changes.0.value.'+key)
      // An object is no plain value, and no field with a form of its own takes a number.
      const wrong=['envelope','change','on','got'].includes(key) ? 7 : {}
      await refusedAt(table, {...value, [key]:wrong}, 'changes.0.value.'+key)
      if(nullable[table].includes(key)) await write(journal, [], [{table, id:value.id, value:{...value, [key]:null}}])
      else await refusedAt(table, {...value, [key]:null}, 'changes.0.value.'+key)
    }
    await refusedAt(table, {...value, extra:1}, 'changes.0.value.extra')
    await refusedAt(table, value, 'changes.0.value.id', 'another')
    await write(journal, [], [{table, id:value.id, value:null}])
    assert.equal(journal.view.row(table, value.id), null, table)
  }
  await refusedAt('edits', {...rows.edits, outcome:'lost'}, 'changes.0.value.outcome')
  await refusedAt('edits', {...rows.edits, kind:'chat'}, 'changes.0.value.kind')
  await refusedAt('replicas', {...rows.replicas, via:'air'}, 'changes.0.value.via')
  await refusedAt('replicas', {...rows.replicas, state:'open'}, 'changes.0.value.state')
  await refusedAt('replicas', {...rows.replicas, envelope:{recipient:'p', keyVersion:1, ephemeral:'e'}}, 'changes.0.value.envelope.box')
  await refusedAt('uploads', {...rows.uploads, state:'active'}, 'changes.0.value.state')
  await refusedAt('uploads', {...rows.uploads, got:['r0', 4]}, 'changes.0.value.got.1')
  await journal.close()
})

test('a held row with on is taken, with on null too, and one without the field or with another word in closed is refused with its place', async () => {
  const {journal}=fresh(), held=four().held
  const put = value => write(journal, [], [{table:'held', id:held.id, value}])
  for(const value of [held, {...held, on:null}, ...['restore','new','discard','followed'].map(closed=>({...held, closed}))]){
    await put(value)
    assert.deepEqual(journal.view.row('held', held.id), value)
  }
  const {on, ...without}=held
  await assert.rejects(put(without), {code:'invalid_change', at:'changes.0.value.on'})
  await assert.rejects(put({...held, closed:'kept'}), {code:'invalid_change', at:'changes.0.value.closed'})
  await journal.close()
})

test('a deleted row is taken and engine-isolation answers not_found for the owner and for a connection', async () => {
  const {journal}=fresh()
  const gone=item('note-1', { status:'deleted', revision:2, body:{ text:'', diagrams:[], published:null, files:[] } })
  await write(journal, [], [{ table:'notes', id:'note-1', value:gone }])
  assert.deepEqual(journal.view.row('notes','note-1'), gone)
  // No right is asked for: the status of the row alone refuses it.
  const isolation=createIsolation({ access:{ rights:()=>assert.fail('rights were asked for') } })
  const asRequester = ref => ({ ...ref, account:{ id:'acct-1', standing:'owner' } })
  for(const requester of [asRequester(ownerRef), asRequester(actorRef)])
    assert.equal(isolation.mayRead(journal.view, requester, journal.view.row('notes','note-1'), []), 'not_found', requester.kind)
  assert.equal(isolation.mayRead(journal.view, asRequester(ownerRef), { ...gone, status:'known' }, []), true)
  await journal.close()
})

// Runs of the past, each with its operation, step, call, effect and reservation. Every second one has ended.
const past = async (journal, count) => {
  for(let i=0; i<count; i++){
    const own={run:'run_'+i, operation:'op_'+i}
    await write(journal, [runOpened({...own, chat:'chat_'+i}), reserved(own), limitReserved({...own, reservation:'resv_'+i}),
      stepOpened(own), callIntended({...own, call:'call_'+i}), intended({...own, receiptId:'rcpt_'+i})])
    if(i%2===0) await write(journal, [stateEntry(0,'running','done',own), stateEntry('run','running','done',own),
      limitSettled({...own, reservation:'resv_'+i})])
  }
}

test('a recent with a time answers the rows that a walk of every entry would', async () => {
  const {journal}=fresh(), {view}=journal
  await past(journal, 20)
  // A late entry of an old run puts it back among the recent ones, and one of no run belongs to none.
  await write(journal, [head({type:'delivered'}, {run:'run_2', operation:'op_2'}), head({type:'setting', name:'x', value:true}, {run:null})])
  const newest=run=>Math.max(...journal.after(run, 0).map(entry=>entry.at))
  for(const since of [0, newest('run_10'), newest('run_2'), newest(null)+1]){
    const wanted=Array.from({length:20}, (_,i)=>i).filter(i=>i%2===1 || newest('run_'+i)>=since).map(i=>'op_'+i)
    assert.deepEqual(view.recent(null, since).map(row=>row.operation), wanted, 'since '+since)
  }
  assert.deepEqual(journal.after(null, 0).map(entry=>entry.type), ['setting'])
  await journal.close()
})

test('the work of a recent with a time does not grow with the entries of other runs', async () => {
  const touched=async count=>{
    const {store, clock, journal}=fresh()
    await past(journal, count)
    await journal.close()
    let reads=0
    const counted=entry=>new Proxy(entry, {get:(of, key)=>{ reads++; return of[key] }})
    const again=open({...store, open:()=>{ const held=store.open(); return {...held, entries:held.entries.map(counted)} }}, clock)
    reads=0
    assert.equal(again.view.recent('connection:conn_a', clock.now()).length, Math.floor(count/2))
    await again.close()
    return reads
  }
  assert.equal(await touched(40), await touched(4))
})

test('a recover over many past runs gives the same view as before', async () => {
  const {store, clock, journal}=fresh()
  await past(journal, 12)
  const child={run:'run_c', operation:'op_c'}
  await write(journal, [runOpened({...child, kind:'child', parent:'run_1'})])
  // A step that is opened again and a call that is intended again stand once, as their newest.
  await write(journal, [stepOpened({run:'run_1', operation:'op_1', title:'Again'}),
    callIntended({run:'run_1', operation:'op_1', call:'call_1', attempt:2})])
  const read=view=>Array.from({length:12}, (_,i)=>['run_'+i, 'op_'+i]).map(([run, op])=>({
    steps:view.steps(run), intents:view.intents(op), reservations:view.reservations(op), children:view.run(run).children,
    running:view.running(null).filter(row=>row.run===run) }))
  const before=read(journal.view), log=journal.after('run_1', 0)
  assert.deepEqual(before[1].steps.map(step=>[step.index, step.title]), [[0,'Again']])
  assert.deepEqual(before[1].intents.map(intent=>[intent.type, intent.body.attempt??null]),
    [['effect.intended',null], ['call.intended',2]])
  assert.deepEqual(before.map(row=>[row.reservations.length, row.running.length]), Array.from({length:12}, (_,i)=>[i%2, i%2]))
  assert.deepEqual(before.map(row=>row.children), Array.from({length:12}, (_,i)=>i===1 ? ['run_c'] : []))
  // A lost answer makes the journal read the store again. A restart does the same from nothing.
  store.fault({at:1, when:'after-flush'})
  await write(journal, [head({type:'setting', name:'x', value:true}, {run:null})])
  assert.deepEqual([read(journal.view), journal.after('run_1', 0)], [before, log])
  store.crash()
  const again=open(store, clock)
  assert.deepEqual([read(again.view), again.after('run_1', 0)], [before, log])
  await again.close()
})

test("with reads queued in a connection's lane, the owner's append that arrives next is served before the queue is empty", async () => {
  const {journal}=fresh()
  const order=[]
  const job=(name, lane)=>journal.transact(()=>{ order.push(name); return {entries:[head({type:'event', name:'progress', value:name})]} }, {lane})
  let owner
  const reads=Array.from({length:20}, (_,i)=>job('read'+i, 'usual'))
  // It comes over a wire: a later turn of the event loop, not a microtask of the job in hand.
  await new Promise(done=>setImmediate(()=>{ owner=job('owner', 'owner'); done() }))
  await Promise.all([...reads, owner])
  assert.ok(order.indexOf('owner')<=2, 'served at place '+order.indexOf('owner'))
  await journal.close()
})

// The row forms that Contract J and Contract 4G gain in step 5, as plain data.
const putRow = (journal, table, value) => write(journal, [], [{table, id:value.id, value}])
const refusedRow = (journal, table, value, at, what) => assert.rejects(putRow(journal, table, value),
  error => error.code==='invalid_change' && error.at==='changes.0.value.'+at, what??at)

test('every old check of this file stays as it is and passes, and a row of step 4 without the new fields is taken', async () => {
  const {journal}=fresh()
  const text=textRow('text_old','earlier'), upload=four().uploads
  for(const [table,value] of [['texts',text.value], ['uploads',upload]]){
    await putRow(journal, table, value)
    // Taken as it stands: nothing is filled in, and a missing field reads as null.
    assert.deepEqual(journal.view.row(table, value.id), value, table)
  }
  await journal.close()
})

test('a texts row with a span and text null is taken. One with both, or with a span that lacks a field, is refused with its place', async () => {
  const {journal}=fresh()
  const whole={...textRow('prev_op','earlier').value, span:null}
  const span={start:0, end:3, text:''}, spanned={...whole, text:null, span}
  for(const value of [whole, spanned, {...whole, text:null}]){
    await putRow(journal, 'texts', value)
    assert.deepEqual(journal.view.row('texts', value.id), value)
  }
  await refusedRow(journal, 'texts', {...whole, span}, 'text')
  for(const key of Object.keys(span)){
    const {[key]:gone, ...rest}=span
    await refusedRow(journal, 'texts', {...spanned, span:rest}, 'span.'+key)
    await refusedRow(journal, 'texts', {...spanned, span:{...span, [key]:null}}, 'span.'+key)
  }
  await refusedRow(journal, 'texts', {...spanned, span:{...span, extra:1}}, 'span.extra')
  await refusedRow(journal, 'texts', {...spanned, span:'earlier'}, 'span')
  await journal.close()
})

test('a reserved uploads row with the three nulls is taken. One null of the three alone, and three nulls in state open, paused or done, are refused with their place', async () => {
  const {journal}=fresh()
  const three=['size','raw','pieces'], none={size:null, raw:null, pieces:null}
  const full={...four().uploads, sound:null, duration:null, block:null}
  const reserved={...full, ...none, got:[], state:'reserved', sound:true, duration:12, block:'block-1'}
  // A reservation that was discarded keeps its nulls, and an upload that was discarded keeps its values.
  for(const value of [reserved, {...reserved, state:'discarded'}, {...full, state:'discarded'}, full]){
    await putRow(journal, 'uploads', value)
    assert.deepEqual(journal.view.row('uploads', value.id), value)
  }
  for(const key of three){
    for(const state of ['open','paused','done','discarded']) await refusedRow(journal, 'uploads', {...full, state, [key]:null}, key, state+' '+key)
    // In a reserved row the place is the first of the three that holds a value.
    await refusedRow(journal, 'uploads', {...full, state:'reserved', [key]:null}, three.find(name=>name!==key), 'reserved '+key)
  }
  for(const state of ['open','paused','done']) await refusedRow(journal, 'uploads', {...full, ...none, state}, 'size', state)
  await refusedRow(journal, 'uploads', {...full, state:'reserved'}, 'size', 'reserved with values')
  for(const key of ['sound','duration','block']) await refusedRow(journal, 'uploads', {...full, [key]:{}}, key)
  await journal.close()
})

test('a refused append over 20,000 earlier entries turns only its own entries into text, and still finds them where they stand and answers not_stored where they do not', async () => {
  const {store, journal}=fresh()
  const earlier=Array.from({length:500}, ()=>head({type:'event', name:'progress', value:1}))
  for(let i=0; i<40; i++) await write(journal, earlier)
  await write(journal, [runOpened()])
  const own=[head({type:'steered', text:'text_a', applied:'now'}), head({type:'steered', text:'text_b', applied:'now'})]
  // What becomes of one refused append, and how often an entry was made into text on the way.
  const refused = async when => {
    const stringify=JSON.stringify
    let texts=0
    JSON.stringify=(value, ...rest)=>{ if(value?.type && value?.seq) texts++; return stringify(value, ...rest) }
    store.fault({at:1, when})
    try { return {answer:await write(journal, own).catch(error=>error.message), texts} }
    finally { JSON.stringify=stringify }
  }
  const lost=await refused('before')
  assert.equal(lost.answer, 'not_stored')
  assert.ok(lost.texts<=2*own.length, lost.texts+' texts')
  const kept=await refused('after-flush')
  assert.equal(kept.answer, 'ok')
  assert.ok(kept.texts<=2*own.length, kept.texts+' texts')
  assert.deepEqual(journal.after('run_1', 20001).map(entry=>entry.text), ['text_a','text_b'])
  await journal.close()
})
