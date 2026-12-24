// What a person says about a chat (Contract 5.13, part 3): title, archive, delete, the queued row and files. All of it
// is synthetic.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { createHistory } from '../hub/chat-history.js'
import { archive, files, queue, remove, rename } from '../hub/chat-marks.js'
import { createStore } from './simulator/store.js'

const all = ['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves = {
  running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]
}
const HOME = 'm-home'
const app = { kind:'coordinator', id:'m-home', account:{id:'acct-1', standing:'owner'}, workspace:'ws-1', machine:HOME,
  grant:'none', origin:'none', author:{kind:'owner', id:'acct-1', label:'none'} }
const appRef = { kind:'coordinator', id:HOME, account:'acct-1', machine:HOME, grant:'none', origin:'none' }
const agentRef = { kind:'connection', id:'conn_a', account:'acct-1', machine:'m-agent', grant:1, origin:{connection:'conn_a', grant:1} }
const owner = { kind:'owner', id:'acct-1', label:'none' }
const shaOf = text => 'sha256:'+createHash('sha256').update(Buffer.from(text)).digest('hex')
const textRow = (id, text) => ({ table:'texts', id, value:{ id, author:owner, text, bytes:Buffer.byteLength(text), sha:shaOf(text) } })
const itemRow = (table, kind, id, body, extra={}) => ({ table, id, value:{ kind, id, revision:1, title:null, account:'acct-1',
  workspace:'ws-1', author:owner, draftedBy:null, withheld:false, restrictedTo:'none', draftOf:'none', ownerOfChat:'none',
  universe:'none', status:'known', operation:null, digest:null, body, ...extra } })

function world () {
  let now = 1000
  const clock = { now:()=>now, sleep:async()=>{} }
  const journal = openJournal({ store:createStore({clock}), clock, moves, versions:[1,0] })
  // As the way 'history' appends: what a function of the marks answers goes into one transaction.
  const act = fn => journal.transact(view => {
    const made = fn(view)
    return { entries:made.entries ?? [], changes:made.changes ?? [], value:made }
  }, {flush:true})
  const write = (entries, changes=[]) => journal.transact(()=>({entries, changes, value:null}), {flush:true})
  return { journal, view:journal.view, act, write, tick:()=>++now, at:()=>now }
}

const head = (run, entry, extra={}) => ({ epoch:1, workspace:'ws-1', account:'acct-1', requester:appRef, run, step:null,
  operation:'op_'+run, ...entry, ...extra })
const receiptOf = (run, action, evidence) => ({ v:1, id:'rcpt_'+run+'_'+action, operation:'op_'+run, action, version:1,
  target:{kind:'none', id:'none', revision:null}, digest:'d', run, step:0, epoch:1, executor:{kind:'coordinator', machine:HOME},
  attempt:1, outcome:'done', proof:'read_back', revision:null, evidence, approver:null, requester:appRef, at:1 })

function turn (w, {chat, run, input={text:'ask of '+run}, answer=null, state='done', references=null, requester=appRef}) {
  const sent = references ? {...input, references} : input
  const entries = [
    head(run, { type:'run.opened', chat, turn:'turn_'+run, kind:'turn', parent:null, contract:1, registry:1, asked:[0],
      deadline:null, automation:null, draftedBy:null }, {requester}),
    head(run, { type:'operation.reserved', action:'luma.ask', version:1, target:{kind:'none', id:'none', revision:null}, digest:'d',
      input:'text_in_'+run, chat, origin:'none', keySha:'k', minted:false, separateFrom:null, deadline:null, base:null,
      commit:null, admission:{ via:'app', connection:'none', grant:'none', epoch:1, registry:1, switches:null,
        standing:'owner', constellation:'c-1', review:false, at:1 } }, {requester}),
    head(run, { type:'step.opened', index:0, action:'luma.ask', title:'Ask', required:true, machine:HOME, provider:null,
      inputRevision:null }, {step:0, requester})
  ]
  const changes = [textRow('text_in_'+run, JSON.stringify(sent))]
  if (answer !== null) {
    changes.push(textRow('text_out_'+run, answer))
    entries.push(head(run, { type:'effect.settled',
      receipt:receiptOf(run, 'luma.ask', {kind:'answer', ref:'text_out_'+run, sha:shaOf(answer)}) }, {step:0, requester}))
  }
  if (state !== 'running') entries.push(head(run, { type:'state', of:'run', from:'running', to:state, reason:null }, {requester}))
  return { entries, changes }
}
const add = async (w, options) => { w.tick(); const made = turn(w, options); await w.write(made.entries, made.changes) }

const none = { has:()=>false, add:()=>{}, signedOut:()=>false, away:()=>false }
const cards = { activityOf:()=>null, resultsOf:()=>[], sourcesOf:()=>[], origin:()=>null }
const history = createHistory({ local:none, machine:HOME, cards })
const markOf = (w, chat) => JSON.parse(w.view.text('chatmark_'+chat).text)

test('a title is 1 to 120 characters on one line, and stands in the mark and not in the row of the chat', async () => {
  const w = world()
  await add(w, {chat:'c1', run:'r1'})
  await w.write([], [itemRow('chats', 'chat', 'c1', {rows:[], turns:[], files:[]}, {title:'Row'})])
  for (const title of ['', 'x'.repeat(121), 'two\nlines', 'two\u2028lines', 7]) {
    assert.deepEqual(rename(w.view, {chat:'c1', title}), {ok:false, code:'invalid_input'})
  }
  assert.deepEqual(rename(w.view, {chat:'nope', title:'x'}), {ok:false, code:'not_found'})
  await w.act(view => rename(view, {chat:'c1', title:'x'.repeat(120)}))
  assert.equal(history.head(w.view, app, 'c1').title, 'x'.repeat(120))
  assert.equal(w.view.row('chats', 'c1').revision, 1)
  assert.deepEqual(markOf(w, 'c1'), {v:1, title:'x'.repeat(120), archived:false, deleted:null, gone:null})
  await w.journal.close()
})

test('archived leaves open and stays readable', async () => {
  const w = world()
  await add(w, {chat:'c1', run:'r1', state:'running'})
  await w.act(view => rename(view, {chat:'c1', title:'Mine'}))
  await w.act(view => archive(view, {chat:'c1', archived:true}))
  assert.deepEqual(history.list(w.view, app, {}).items, [])
  assert.deepEqual(history.list(w.view, app, {filter:'archived'}).items.map(i=>i.title), ['Mine'])
  assert.equal(history.page(w.view, app, {chat:'c1'}).turns[0].state, 'running')
  assert.equal(history.sees(w.view, app, 'c1'), true)
  await w.act(view => archive(view, {chat:'c1', archived:false}))
  assert.deepEqual(history.list(w.view, app, {}).items.map(i=>i.title), ['Mine'])
  assert.deepEqual(archive(w.view, {chat:'nope', archived:true}), {ok:false, code:'not_found'})
  assert.deepEqual(archive(w.view, {chat:'c1', archived:'yes'}), {ok:false, code:'invalid_input'})
  await w.journal.close()
})

test('remove: refused while a run or a card is open, then the receipts stay and each turn ID is in the mark. A marker word was put into an ask, a steer, an answer, a report, a card, a stored input, the goal and the inputs of a launch, a candidate, an answer to a question and kept read data: no row of texts holds it afterwards, and a text that another chat names too is still there', async () => {
  const w = world()
  const M = 'marker7741'
  await w.write([], [itemRow('chats', 'chat', 'c1',
    {rows:[{author:owner, text:'old', at:1}], turns:[{turn:'old-1', at:1, ask:{text:'old', cut:false}, answer:null}],
      files:['file-1']}, {title:'Row title'}),
    itemRow('files', 'file', 'file-1', {chat:'c1', name:'a.txt', text:M, sha:shaOf(M)})])
  await add(w, {chat:'c1', run:'r1', input:{text:'ask '+M}, answer:'answer '+M, state:'running'})
  await add(w, {chat:'c2', run:'r2', state:'done'})
  const texts = ['text_steer','text_card','text_cands','text_question','text_read','text_goal','text_cont','text_lin',
    'text_report','text_shared']
  await w.write([
    head('r1', { type:'steered', text:'text_steer', applied:'now' }),
    head('r1', { type:'steered', text:'text_shared', applied:'now' }),
    head('r2', { type:'steered', text:'text_shared', applied:'now' }),
    head('r1', { type:'handoff.raised', handoff:'h1', class:'question', reason:null, target:{kind:'note', id:'n', revision:null},
      digest:'d', card:'text_card', pinned:[], candidates:'text_cands', decline:null, prompt:null, expires:99999,
      control:'answer', private:false, answerers:'owner' }, {step:0}),
    head('r1', { type:'read', receipt:receiptOf('r1', 'web.read', null), data:'text_read' }, {step:0}),
    head('r1', { type:'launch.intended', attempt:1, label:null, price:'unpriced', launch:{ v:1, operation:'lx', run:'r1',
      step:0, machine:HOME, provider:'p', connection:'none', action:'tasks.run', version:1, digest:'d', workspace:'ws-1',
      model:'m', mode:'ask', permission:'ask', routeRevision:1, epoch:1, deadline:9, lostContactMs:1, needsApprover:false,
      bridge:false, effort:null, target:{kind:'machine', id:HOME, revision:null}, requester:appRef, actor:appRef, goal:'text_goal',
      continuity:'text_cont', inputs:[{id:'n', revision:1, sha:'s', name:'n', text:'text_lin'}],
      budget:{calls:1, wallMs:1, outputBytes:1, hold:1}, approver:null, resultTo:{chat:'c1', turn:null} } }, {step:0}),
    head('r1', { type:'launch.settled', report:'text_report', files:[], usage:null,
      receipt:receiptOf('r1', 'tasks.run', {kind:'report', ref:'text_report', sha:'s'}) }, {step:0})
  ], texts.map(id => textRow(id, id+' '+M)))

  assert.deepEqual(remove(w.view, {chat:'c1', now:5}), {ok:false, code:'busy'})
  await w.write([head('r1', { type:'state', of:'run', from:'running', to:'waiting', reason:null })])
  assert.deepEqual(remove(w.view, {chat:'c1', now:5}), {ok:false, code:'busy'})
  await w.write([head('r1', { type:'state', of:'run', from:'waiting', to:'blocked', reason:null })])
  // The run has ended, and its card is still open.
  assert.deepEqual(remove(w.view, {chat:'c1', now:5}), {ok:false, code:'busy'})
  await w.write([head('r1', { type:'handoff.answered', handoff:'h1', decision:'answer', digest:'d', surface:'app',
    proofClass:'none', choice:null, by:appRef, text:'text_question' }, {step:0})])
  // An unknown run does not hold the chat.
  await add(w, {chat:'c1', run:'r3', state:'unknown'})
  await w.write([], [textRow('chatqueue_c1', JSON.stringify({v:1, text:M}))])
  assert.ok(w.view.rows('texts').some(row => row.text?.includes(M)))

  const receipts = w.view.receipts('r1')
  const made = await w.act(view => remove(view, {chat:'c1', now:5}))
  assert.equal(made.ok, true)
  assert.deepEqual(w.view.rows('texts').filter(row => row.text?.includes(M)).map(row => row.id), ['text_shared'])
  const gone = w.view.text('text_in_r1')
  assert.equal(gone.text, null)
  assert.ok(gone.bytes > 0 && gone.sha.startsWith('sha256:'))
  assert.equal(w.view.text('chatqueue_c1'), null)
  assert.deepEqual(w.view.receipts('r1'), receipts)
  assert.deepEqual(markOf(w, 'c1'), {v:1, title:null, archived:false, deleted:{at:5, turns:['old-1','turn_r1','turn_r3']}, gone:null})
  const row = w.view.row('chats', 'c1')
  assert.deepEqual([row.status, row.revision, row.title, row.body], ['deleted', 2, null, {rows:[], turns:[], files:[]}])
  const file = w.view.row('files', 'file-1')
  assert.deepEqual([file.status, file.revision, file.body.text], ['deleted', 2, ''])
  assert.equal(w.view.text('text_in_r2').text, JSON.stringify({text:'ask of r2'}))
  assert.equal(history.sees(w.view, app, 'c1'), false)
  for (const again of [remove(w.view, {chat:'c1', now:6}), rename(w.view, {chat:'c1', title:'back'}),
    archive(w.view, {chat:'c1', archived:false}), queue(w.view, {v:1, chat:'c1'}, 'c1')]) {
    assert.deepEqual(again, {ok:false, code:'not_found'})
  }
  await w.journal.close()
})

test('the queued row is written whole and taken away, and a deleted chat takes none', async () => {
  const w = world()
  await add(w, {chat:'c1', run:'r1'})
  const item = {v:1, id:'q1', chat:'c1', text:'and then'}
  await w.act(view => queue(view, item, 'c1'))
  assert.deepEqual(JSON.parse(w.view.text('chatqueue_c1').text), item)
  await w.act(view => queue(view, null, 'c1'))
  assert.equal(w.view.text('chatqueue_c1'), null)
  assert.deepEqual(queue(w.view, null, 'c1').changes, [])
  await w.journal.close()
})

const items = [{id:'file_one', name:'one.txt', text:'first'}, {id:'file_two', name:'two.txt', text:'second'}]

test('files: the same items twice give one row each, other content under one ID is key_reused, and a deleted chat is not_found', async () => {
  const w = world()
  await add(w, {chat:'c1', run:'r1'})
  const first = await w.act(view => files(view, {chat:'c1', items, now:5, requester:app}))
  assert.deepEqual(first.value.references.map(r => [r.kind, r.id, r.workspace, r.revision, r.label]),
    [['file','file_one','ws-1',1,'one.txt'], ['file','file_two','ws-1',1,'two.txt']])
  const again = files(w.view, {chat:'c1', items, now:6, requester:app})
  assert.equal(again.ok, true)
  assert.deepEqual(again.changes, [])
  assert.equal(w.view.rows('files').length, 2)
  assert.deepEqual(files(w.view, {chat:'c1', items:[{...items[0], text:'changed'}], now:7, requester:app}),
    {ok:false, code:'key_reused'})
  assert.deepEqual(files(w.view, {chat:'c1', items:[{id:'file_x', name:'a', text:'1'}, {id:'file_x', name:'a', text:'2'}], now:7, requester:app}),
    {ok:false, code:'key_reused'})
  await w.act(view => remove(view, {chat:'c1', now:8}))
  assert.deepEqual(files(w.view, {chat:'c1', items, now:9, requester:app}), {ok:false, code:'not_found'})
  await w.journal.close()
})

test('a file of a turn shows, and goes with its chat', async () => {
  const w = world()
  const made = await w.act(view => files(view, {chat:'c1', items:[items[0]], now:5, requester:app}))
  const {kind, id, revision} = made.value.references[0]
  await add(w, {chat:'c1', run:'r1', references:[{kind, id, revision}]})
  assert.equal(history.page(w.view, app, {chat:'c1'}).turns[0].ask.references[0].id, 'file_one')
  const row = w.view.row('files', 'file_one')
  assert.deepEqual(row.body, {chat:'c1', name:'one.txt', text:'first', sha:shaOf('first')})
  assert.deepEqual([row.ownerOfChat, row.account, row.status], ['none', 'acct-1', 'known'])
  await w.act(view => remove(view, {chat:'c1', now:8}))
  assert.equal(w.view.row('files', 'file_one').body.text, '')
  assert.equal(w.view.row('files', 'file_one').status, 'deleted')
  await w.journal.close()
})

test('a file takes the owner of its chat, and the chat of a connection takes none', async () => {
  const w = world()
  await add(w, {chat:'agents', run:'r1', requester:agentRef})
  assert.deepEqual(files(w.view, {chat:'agents', items, now:5, requester:app}), {ok:false, code:'unsupported'})
  const phone = {...app, kind:'device', id:'phone-1', machine:'m-phone'}
  await w.act(view => files(view, {chat:'new', items:[items[0]], now:5, requester:phone}))
  assert.deepEqual(w.view.row('files', 'file_one').ownerOfChat,
    {kind:'device', id:'phone-1', account:'acct-1', machine:'m-phone', grant:'none', origin:'none'})
  await add(w, {chat:'mine', run:'r2'})
  await w.act(view => files(view, {chat:'mine', items:[items[1]], now:5, requester:phone}))
  assert.equal(w.view.row('files', 'file_two').ownerOfChat, 'none')
  await w.journal.close()
})
