import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contractVersion, moves } from '../hub/engine-contract.js'
import { openJournal } from '../hub/engine-journal.js'
import { createWorkspace } from '../hub/workspace.js'
import { deviceKeys, open, unwrap } from '../web/workspace-crypto.js'
import { clock as scripted } from './simulator/clock.js'
import { products } from './simulator/products.js'
import { createStore } from './simulator/store.js'

const account='acct-1', workspace='ws-1'
const T0='one\ntwo\nthree\nfour\nfive\n'
const line1=(text,word)=>text.replace(/^[^\n]*/,word)
const far=(text,word='FIVE')=>text.replace('five',word)
const TA=line1(T0,'ONE from A'), TB=line1(T0,'ONE from B')

async function world(){
  const clock=scripted({at:1000}), store=createStore({clock})
  const journal=openJournal({store, clock, moves, versions:[contractVersion, contractVersion-1]})
  const versions=[new Uint8Array(32).fill(1)]
  const keys={current:()=>({version:versions.length, key:versions.at(-1)}), at:v=>versions[v-1]??null,
    next:async()=>{ versions.push(new Uint8Array(32).fill(versions.length+1)); return keys.current() }}
  let ids=0
  const head={epoch:1, workspace, account, run:null, step:null, operation:null,
    requester:{kind:'coordinator', id:'m-0', account, machine:'m-0', grant:'none', origin:'none'}}
  const ws=createWorkspace({journal, clock, newId:()=>'new-'+(++ids), workspace, account, keys, head, limits:{}})
  const view=journal.view
  const write=changes=>journal.transact(()=>({changes}))
  const w={clock, store, journal, keys, ws, view, write, head,
    note:(id='n1')=>view.row('notes', id),
    open:(id='n1')=>view.rows('held').filter(row=>row.item===id && !row.closed),
    held:id=>view.row('held', id),
    restored:(line, ancestry=[{line:'first', until:0}])=>journal.transact(()=>({entries:[{...head, type:'setting',
      name:'restored', value:{backupAt:1, epoch:1, line, ancestry}}]})),
    seed:(id='n1', text=T0, extra={})=>write([{table:'notes', id, value:row(id, text, extra)}])}
  w.device=async (name, via='direct', own={})=>{
    const pair=await deviceKeys()
    const enrolled=await ws.enrol({device:name, publicKey:pair.publicKey, via})
    const channel={device:name, account, workspace, ...own}
    let ops=0, envelope=enrolled.envelope
    const d={channel, pair, enrolled,
      submit:request=>ws.submit(channel, request),
      request:(change, {id='n1', on=null, line='first', base=null, operation}={})=>
        ({operation:operation??name+'-'+(++ops), kind:'note', id, base, change, on, line}),
      send:(change, options)=>d.submit(d.request(change, options)),
      edit:(fields, on, options={})=>d.send({op:'edit', fields}, {on, ...options}),
      // A text typed over another one.
      type:(from, to, options)=>d.edit({text:to}, {text:from}, options),
      remove:(on, options={})=>d.send({op:'delete'}, {on:on??whole(w.note(options.id)), ...options}),
      resolve:(held, choice, options={})=>d.send({op:'resolve', held, choice},
        {on:options.on===undefined ? whole(w.note(options.id)) : options.on, ...options}),
      feed:(cursor=0, line='first')=>ws.feed(channel, {cursor, line}),
      key:async answer=>unwrap({envelope:answer.envelope??envelope, workspace, publicKey:pair.publicKey, privateKey:pair.privateKey}),
      async read(answer){
        const key=await d.key(answer)
        return Promise.all(answer.rows.map(async entry=>{
          if(entry.box===null) return entry
          const {table, id, revision}=entry
          const bytes=await open(key, [account, workspace, table, id, revision, answer.keyVersion], Buffer.from(entry.box, 'base64url'))
          return {...entry, row:JSON.parse(Buffer.from(bytes).toString())}
        }))
      }}
    return d
  }
  return w
}

function row(id, text, extra={}){
  const {title=null, ...rest}=extra
  return {kind:'note', id, revision:1, title, account, workspace, author:{kind:'owner', id:'none', label:'none'},
    draftedBy:null, withheld:false, restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none',
    status:'known', operation:null, digest:null,
    body:{text, diagrams:[], published:null, files:[], pinned:false, draft:false, createdAt:1, updatedAt:1}, ...rest}
}
// The on of a delete: the whole row as it was shown.
function whole(note){
  if(!note) return null
  const {createdAt, updatedAt, was, ...body}=note.body
  return {status:note.status, title:note.title, ...body}
}
const outcome=answer=>answer.ok ? answer.outcome : answer.code
const text=(w, id)=>w.note(id).body.text

async function pair(){
  const w=await world()
  await w.seed()
  return {w, a:await w.device('a'), b:await w.device('b')}
}
// B wrote line one first, so what A wrote there is held.
async function conflict(){
  const at=await pair()
  await at.b.type(T0, TB)
  const answer=await at.a.type(T0, TA)
  assert.equal(outcome(answer), 'held')
  return {...at, h:answer.held}
}

test('each of the eight rules with its outcome, and each again under the same operation', async()=>{
  const {w, a, b}=await pair()
  const twice=async (device, request, expected)=>{
    const first=await device.submit(request)
    assert.equal(outcome(first), expected)
    const before=[w.view.rows('notes'), w.view.rows('held'), w.view.rows('edits')]
    assert.deepEqual(await device.submit(request), first)
    assert.deepEqual([w.view.rows('notes'), w.view.rows('held'), w.view.rows('edits')], before)
    return first
  }
  // 2
  const applied=a.request({op:'edit', fields:{text:far(T0)}}, {on:{text:T0}})
  assert.equal((await twice(a, applied, 'applied')).revision, 2)
  assert.equal(w.view.text('prev_'+applied.operation).text.includes('five'), true)
  // 1
  assert.equal(outcome(await a.submit({...applied, change:{op:'edit', fields:{text:T0}}})), 'key_reused')
  // 3
  assert.equal((await twice(b, b.request({op:'edit', fields:{text:far(T0)}}, {on:{text:T0}}), 'already')).revision, 2)
  // 4
  await twice(b, b.request({op:'edit', fields:{text:line1(T0, 'ONE')}}, {on:{text:T0}}), 'merged')
  assert.equal(text(w), far(line1(T0, 'ONE')))
  // 5
  const held=await twice(a, a.request({op:'edit', fields:{text:TA}}, {on:{text:T0}}), 'held')
  assert.equal(w.held(held.held).change.fields.text, TA)
  assert.deepEqual(w.held(held.held).on, {text:T0})
  assert.equal(text(w), far(line1(T0, 'ONE')))
  // 6
  const stale={...whole(w.note()), title:'another'}
  await twice(a, a.request({op:'delete'}, {on:stale}), 'held')
  assert.equal(w.note().status, 'known')
  await twice(b, b.request({op:'delete'}, {on:whole(w.note())}), 'applied')
  assert.equal(w.note().status, 'deleted')
  assert.deepEqual(w.note().body, {text:'', diagrams:[], published:null, files:[]})
  await twice(a, a.request({op:'delete'}, {on:stale}), 'already')
  // 7
  await twice(a, a.request({op:'edit', fields:{title:'x'}}, {on:{title:null}}), 'held')
  await twice(a, a.request({op:'edit', fields:{text:'x'}}, {id:'unknown', on:{text:''}}), 'held')
  assert.equal(w.note('unknown'), null)
  await twice(a, a.request({op:'restore'}, {on:{status:'deleted'}}), 'applied')
  assert.equal(text(w), far(line1(T0, 'ONE')))
  // 8. The title edit named no field of the held text, so one row holds both.
  assert.equal(w.held(held.held).closed, 'followed')
  const [now]=w.open()
  assert.deepEqual(now.change.fields, {text:TA, title:'x'})
  const answer=await twice(a, a.request({op:'resolve', held:now.id, choice:'discard'}, {on:whole(w.note())}), 'applied')
  assert.equal(answer.held, now.id)
  assert.equal(w.held(now.id).closed, 'discard')
  assert.equal(outcome(await a.resolve('no-such-row', 'discard')), 'not_found')
  // create
  await twice(a, a.request({op:'create', fields:{text:'new'}}, {id:'n2'}), 'applied')
  await twice(b, b.request({op:'create', fields:{text:'new'}}, {id:'n2'}), 'already')
  await twice(b, b.request({op:'create', fields:{text:'other'}}, {id:'n2'}), 'held')
  assert.equal(text(w, 'n2'), 'new')
})

test('two offline edits in both orders end in the same text on both replicas', async()=>{
  const ends=[]
  for(const order of [[0,1],[1,0]]){
    const {w, a, b}=await pair()
    const sends=[()=>a.type(T0, line1(T0, 'ONE')), ()=>b.type(T0, far(T0))]
    for(const i of order) assert.ok((await sends[i]()).ok)
    const [fromA, fromB]=[await a.read(await a.feed()), await b.read(await b.feed())]
    assert.deepEqual(fromA.map(r=>r.row), fromB.map(r=>r.row))
    ends.push(fromA[0].row.body.text)
    assert.equal(w.open().length, 0)
  }
  assert.equal(ends[0], far(line1(T0, 'ONE')))
  assert.equal(ends[1], ends[0])
})

test('an edit and a deletion in both orders, each of the three choices, an answer that comes twice', async()=>{
  for(const deleteFirst of [true, false]) for(const choice of ['restore','new','discard']){
    const {w, a, b}=await pair()
    const seen=whole(w.note())
    if(deleteFirst) await b.remove(seen)
    const edit=await a.type(T0, TA)
    const gone=deleteFirst ? null : await b.remove(seen)
    const h=(deleteFirst ? edit : gone).held
    assert.ok(h, 'one of the two is held')
    assert.equal(w.note().status, deleteFirst ? 'deleted' : 'known')
    const request=a.request({op:'resolve', held:h, choice}, {on:whole(w.note())})
    const first=await a.submit(request)
    assert.deepEqual(await a.submit(request), first)
    const notes=w.view.rows('notes').length
    if(choice==='new' && !deleteFirst){
      assert.equal(first.code, 'invalid_input')
      assert.equal(w.held(h).closed, null)
      continue
    }
    assert.equal(outcome(first), 'applied')
    assert.equal(w.held(h).closed, choice)
    if(deleteFirst){
      assert.equal(w.note().status, choice==='restore' ? 'known' : 'deleted')
      if(choice==='restore') assert.equal(text(w), TA)
      if(choice==='new') assert.equal(text(w, 'new-1'), TA)
    } else {
      assert.equal(w.note().status, choice==='restore' ? 'deleted' : 'known')
      if(choice==='discard') assert.equal(text(w), TA)
    }
    // A second answer to a closed row
    const before=w.view.rows('notes')
    assert.equal(outcome(await b.resolve(h, 'discard')), 'already')
    assert.deepEqual(w.view.rows('notes'), before)
    assert.equal(before.length, notes)
  }
})

test('a new replica gets a snapshot that holds a row with no edits row. One with a higher cursor from another line gets a snapshot too, and its edit is held although the row stands at the same revision number. Equal content is already', async()=>{
  const {w, a}=await pair()
  const first=await a.feed(0, null)
  assert.equal(first.snapshot, true)
  assert.equal(first.line, 'first')
  assert.deepEqual(first.ancestry, [])
  assert.deepEqual((await a.read(first)).map(r=>[r.table, r.id, r.n]), [['notes','n1',0]])
  await w.restored('r1')
  const other=await a.feed(40, 'first')
  assert.equal(other.snapshot, true)
  assert.equal(other.line, 'r1')
  assert.equal(other.rows.length, 1)
  const held=await a.edit({text:TA}, {text:T0}, {base:1})
  assert.equal(outcome(held), 'held')
  assert.equal(w.note().revision, 1)
  assert.equal(w.held(held.held).on, null)
  assert.equal(outcome(await a.edit({text:T0}, {text:'older'}, {base:1})), 'already')
})

test('a removed replica gets not_connected, and the box of the next feed does not open with the old key', async()=>{
  const {w, a, b}=await pair()
  await a.send({op:'edit', fields:{pinned:true}}, {on:{pinned:false}})
  const old=await b.key(await b.feed())
  await a.feed()
  await w.ws.acknowledge(a.channel, 1)
  await w.ws.remove('a')
  assert.deepEqual(await a.feed(), {ok:false, code:'not_connected'})
  assert.equal(outcome(await a.type(T0, TA)), 'not_connected')
  assert.equal(w.view.row('replicas', 'a').state, 'removed')
  assert.equal(w.view.row('replicas', 'a').cursor, 1)
  const next=await b.feed()
  assert.equal(next.keyVersion, 2)
  const {table, id, revision, box}=next.rows[0]
  await assert.rejects(open(old, [account, workspace, table, id, revision, next.keyVersion], Buffer.from(box, 'base64url')), /box_refused/)
  assert.equal((await b.read(next))[0].row.body.pinned, true)
})

test('a member, another account and a withheld note for a relay replica: not_found, and no trace in the feed', async()=>{
  const w=await world()
  await w.seed('mine')
  await w.seed('member', 'canary', {author:{kind:'member', id:'x', label:'none'}})
  await w.seed('theirs', 'canary', {account:'acct-2'})
  await w.seed('secret', 'canary', {withheld:true})
  const relay=await w.device('r', 'relay'), direct=await w.device('d', 'direct')
  const stranger=await w.device('s', 'direct', {account:'acct-2'})
  for(const id of ['member','theirs','secret']){
    assert.deepEqual(await relay.edit({text:'x'}, {text:'canary'}, {id}), {ok:false, code:'not_found'})
    assert.deepEqual(await relay.remove(null, {id}), {ok:false, code:'not_found'})
  }
  assert.deepEqual(await stranger.type(T0, TA, {id:'mine'}), {ok:false, code:'not_found'})
  assert.deepEqual(await stranger.feed(), {ok:false, code:'not_found'})
  assert.equal(w.view.rows('edits').length, 0)
  assert.equal(w.view.rows('held').length, 0)
  assert.deepEqual((await relay.feed()).rows.map(r=>r.id), ['mine'])
  // A direct device sees the withheld note, and its held text stays off the relay.
  assert.deepEqual((await direct.feed()).rows.map(r=>r.id).sort(), ['mine','secret'])
  await direct.edit({text:'new'}, {text:'old'}, {id:'secret'})
  assert.deepEqual((await relay.feed()).rows.map(r=>r.id), ['mine'])
  const later=await relay.feed(1, 'first')
  assert.deepEqual([later.rows, later.next], [[], 1])
})

test('a save by the engine through recorded(products) shows in the feed', async()=>{
  const {w, a}=await pair()
  const port=products({clock:w.clock}), recorded=w.ws.recorded(port)
  const author={kind:'owner', id:'none', label:'none'}
  const actor={account, kind:'coordinator', id:'m-0'}
  const command=(action, operation, target, input)=>({action, operation, digest:'d-'+operation, target, actor, workspace, input})
  const run=(cmd, item)=>w.journal.transact(view=>{
    const made=recorded.change(view, {command:cmd, item:item(view), author})
    assert.ok(made.ok, made.code)
    return {changes:made.changes, value:made}
  })
  await run(command('notes.draft.change', 'op_stage', {kind:'note', id:'n1', revision:1},
    {note:'n1', base_revision:1, content:far(T0)}), view=>view.row('notes', 'n1'))
  assert.equal(w.view.rows('edits').length, 0)
  await run(command('notes.save', 'op_save', {kind:'note', id:'n1', revision:1}, {}), view=>view.row('drafts', 'draft_stage'))
  assert.deepEqual(w.view.row('edits', 'op_save').device, 'none')
  assert.ok(w.view.text('prev_save'))
  const answer=await a.feed(0)
  assert.equal(answer.next, 1)
  assert.equal((await a.read(answer))[0].row.body.text, far(T0))
  await run(command('notes.undo', 'op_undo', {kind:'note', id:'n1', revision:2}, {operation:'op_save'}), view=>view.row('notes', 'n1'))
  assert.ok(w.view.text('prev_undo').text.includes('FIVE'))
  const later=await a.read(await a.feed(1))
  assert.deepEqual(later.map(r=>[r.id, r.n, r.row.body.text]), [['n1', 2, T0]])
  assert.equal(recorded.read, port.read)
})

test('a stop between keys.next() and the append of a removal: the next feed gives a replica that stays an envelope that opens', async()=>{
  const {w, b}=await pair()
  w.store.fault({when:'before'})
  assert.equal((await w.ws.remove('a')).code, 'coordinator_offline')
  assert.equal(w.view.row('replicas', 'a').state, 'active')
  assert.equal(w.view.row('replicas', 'b').keyVersion, 1)
  const answer=await b.feed()
  assert.equal(answer.keyVersion, 2)
  assert.equal(w.view.row('replicas', 'b').keyVersion, 2)
  assert.equal((await b.read(answer))[0].row.body.text, T0)
})

test('three edits of one note made offline, another device changed a far line meanwhile: all are merged, both texts stand and nothing asks', async()=>{
  const {w, a, b}=await pair()
  await b.type(T0, far(T0))
  const one=line1(T0, 'ONE'), two=one.replace('two', 'TWO'), three=two.replace('three', 'THREE')
  for(const [from, to] of [[T0,one],[one,two],[two,three]]) assert.equal(outcome(await a.type(from, to)), 'merged')
  assert.equal(text(w), far(three))
  assert.equal(w.view.rows('held').length, 0)
})

const A2=line1(T0, 'ONE from A, more'), A3=line1(T0, 'ONE from A, more still')

test('three edits of one note made offline, another device changed the same line: one open held row with the newest text, and the note keeps the other text', async()=>{
  const {w, a}=await conflict()
  const two=await a.type(TA, A2), three=await a.type(A2, A3)
  assert.deepEqual([outcome(two), outcome(three)], ['held','held'])
  assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text, r.on.text]), [[three.held, A3, T0]])
  assert.equal(text(w), TB)
})

test('an edit that takes the conflict back is merged or already, and nothing asks any more', async()=>{
  const {w, a, h}=await conflict()
  assert.ok(['merged','already'].includes(outcome(await a.type(TA, T0))))
  assert.equal(w.held(h).closed, 'followed')
  assert.equal(w.open().length, 0)
  assert.equal(text(w), TB)
})

test('behind a held text a pin, a title and a far line land, and the held row has the newest text', async()=>{
  const {w, a}=await conflict()
  assert.equal(outcome(await a.edit({pinned:true}, {pinned:false})), 'applied')
  assert.equal(outcome(await a.edit({title:'Plan'}, {title:null})), 'applied')
  const answer=await a.type(TA, far(TA))
  assert.equal(outcome(answer), 'merged')
  assert.deepEqual([w.note().body.pinned, w.note().title, text(w)], [true, 'Plan', far(TB)])
  assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text]), [[answer.held, far(TA)]])
})

test('an edit and then a deletion, a deletion and then a restore, each with and without a change by another device', async()=>{
  for(const other of [false, true]){
    const {w, a, b}=await pair()
    const seen=whole(w.note())
    if(other) await b.edit({title:'B'}, {title:null})
    await a.type(T0, TA)
    const gone=await a.remove({...seen, text:TA})
    assert.equal(outcome(gone), other ? 'held' : 'applied')
    assert.equal(w.note().status, other ? 'known' : 'deleted')
  }
  for(const other of [false, true]){
    const {w, a, b}=await pair()
    const seen=whole(w.note())
    if(other) await b.edit({title:'B'}, {title:null})
    const gone=await a.remove(seen)
    const back=await a.send({op:'restore'}, {on:{status:'deleted'}})
    assert.equal(outcome(back), other ? 'already' : 'applied')
    assert.deepEqual([w.note().status, text(w), w.note().title], ['known', T0, other ? 'B' : null])
    assert.equal(w.open().length, 0)
    if(other) assert.equal(w.held(gone.held).closed, 'followed')
  }
})

test('a deletion made before a recording arrived in the note is held', async()=>{
  const {w, a}=await pair()
  const seen=whole(w.note()), note=w.note()
  await w.write([{table:'notes', id:'n1', value:{...note, revision:2, body:{...note.body, files:['m1']}}}])
  assert.equal(outcome(await a.remove(seen)), 'held')
  assert.equal(w.note().status, 'known')
})

test('a choice for a held row that was followed is already, writes nothing, and the new row still asks', async()=>{
  const {w, a, h}=await conflict()
  const two=await a.type(TA, A2)
  const before=[w.view.rows('notes'), w.view.rows('held')]
  assert.equal(outcome(await a.resolve(h, 'discard')), 'already')
  assert.deepEqual([w.view.rows('notes'), w.view.rows('held')], before)
  assert.deepEqual(w.open().map(r=>r.id), [two.held])
})

test('restore after the note changed again: a far line stays, and for the same line the held row asks again', async()=>{
  {
    const {w, a, b, h}=await conflict()
    const shown=whole(w.note())
    await b.type(TB, far(TB))
    assert.equal(outcome(await a.resolve(h, 'restore', {on:shown})), 'merged')
    assert.equal(text(w), far(TA))
    assert.equal(w.held(h).closed, 'restore')
  }
  const {w, a, b, h}=await conflict()
  const shown=whole(w.note()), again=line1(T0, 'ONE once more')
  await b.type(TB, again)
  const answer=await a.resolve(h, 'restore', {on:shown})
  assert.deepEqual([outcome(answer), answer.held], ['held', h])
  assert.equal(text(w), again)
  assert.equal(w.held(h).closed, null)
  assert.equal(w.view.rows('held').length, 1)
})

test('an edit behind a held one that was resolved by restore, new and discard, each far and near', async()=>{
  for(const choice of ['restore','new','discard']) for(const near of [false, true]){
    const {w, a, h}=await conflict()
    await a.resolve(h, choice)
    const to=near ? line1(TA, 'ONE again') : far(TA)
    const answer=await a.type(TA, to)
    const expected=choice==='restore' ? 'applied' : near ? 'held' : 'merged'
    assert.equal(outcome(answer), expected, choice+' '+near)
    assert.equal(text(w), choice==='restore' ? to : near ? TB : far(TB))
    assert.equal(w.open().length, expected==='held' ? 1 : 0)
  }
})

test('a pin and then a text from another line: the pin is already, the text is held and the present text stays', async()=>{
  const {w, a}=await pair()
  await w.seed('n1', T0, {body:{...row('n1', T0).body, pinned:true}})
  await w.restored('r1')
  assert.equal(outcome(await a.edit({pinned:true}, {pinned:false})), 'already')
  const answer=await a.type(T0, TA)
  assert.equal(outcome(answer), 'held')
  assert.equal(text(w), T0)
  assert.equal(w.held(answer.held).on, null)
})

test('a held edit with the same change as an open held row makes no second one', async()=>{
  const {w, b, h}=await conflict()
  const c=await w.device('c')
  const answer=await c.type(T0, TA)
  assert.deepEqual([outcome(answer), answer.held], ['held', h])
  assert.equal(w.view.rows('held').length, 1)
  assert.ok(b)
})

test('the feed after the choice new brings the new note and the closed held row, and the feed after an upload brings the media row and its note', async()=>{
  const {w, a, h}=await conflict()
  const before=(await a.feed()).next
  await a.resolve(h, 'new')
  const rows=await a.read(await a.feed(before))
  assert.deepEqual(rows.map(r=>r.table+'/'+r.id).sort(), ['held/'+h, 'notes/n1', 'notes/new-1'])
  assert.equal(rows.find(r=>r.table==='held').row.closed, 'new')
  const note=w.note(), top=before+1
  const media={...row('m1', ''), kind:'media', body:{type:'audio/webm', note:'n1'}}
  await w.write([{table:'media', id:'m1', value:media},
    {table:'notes', id:'n1', value:{...note, revision:note.revision+1, body:{...note.body, files:['m1']}}},
    {table:'edits', id:'up-1', value:{id:'up-1', n:top+1, workspace, account, device:'a', kind:'media', item:'m1',
      base:null, digest:'d', outcome:'applied', revision:1, held:null, at:1}}])
  const uploaded=await a.feed(top)
  assert.deepEqual(uploaded.rows.map(r=>[r.table, r.id, r.n]).sort(), [['media','m1',top+1], ['notes','n1',top+1]])
})

test('after a restore, an edit that follows a held one of the lost line is held with it, and a line that only the device still has stays in the held row', async()=>{
  const {w, a}=await pair()
  const lost=T0+'six from A\n', one=line1(lost, 'ONE'), two=one.replace('two', 'TWO')
  await w.restored('r1')
  const first=await a.type(lost, one), second=await a.type(one, two)
  assert.deepEqual([outcome(first), outcome(second)], ['held','held'])
  assert.equal(text(w), T0)
  assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text, r.on]), [[second.held, two, null]])
})

test("the choice restore with the device's own text as its on is not clean: the row stays open and asks again", async()=>{
  const {w, a, h}=await conflict()
  const answer=await a.resolve(h, 'restore', {on:{...whole(w.note()), text:TA}})
  assert.deepEqual([outcome(answer), answer.held], ['held', h])
  assert.equal(w.held(h).closed, null)
  assert.equal(text(w), TB)
})

test('an edit is never joined into a held delete, and a held text is never joined into a later delete that was not made on it: both rows stay open', async()=>{
  {
    const {w, a, b}=await pair()
    const seen=whole(w.note())
    await b.type(T0, TB)
    const gone=await a.remove(seen), edit=await a.type(T0, TA)
    assert.deepEqual([outcome(gone), outcome(edit)], ['held','held'])
    assert.deepEqual(w.open().map(r=>r.id).sort(), [gone.held, edit.held].sort())
    assert.equal(w.held(gone.held).change.fields?.text, undefined)
  }
  const {w, a, h}=await conflict()
  const gone=await a.remove({...whole(w.note()), title:'stale'})
  assert.equal(outcome(gone), 'held')
  assert.deepEqual(w.open().map(r=>r.id).sort(), [h, gone.held].sort())
  assert.equal(w.held(gone.held).change.fields?.text, undefined)
})

test('the feed after the choice new brings the old note too, and an item with no row at all comes as a row with box null', async()=>{
  const {a, h}=await conflict()
  const before=(await a.feed()).next
  await a.resolve(h, 'new')
  const after=await a.feed(before)
  assert.ok(after.rows.some(r=>r.table==='notes' && r.id==='n1' && r.box!==null))
  const ghost=await a.type('x', 'y', {id:'ghost'})
  const rows=(await a.feed(after.next)).rows
  assert.deepEqual(rows.find(r=>r.table==='notes'), {table:'notes', id:'ghost', revision:0, n:after.next+1, box:null})
  assert.ok(rows.some(r=>r.table==='held' && r.id===ghost.held))
})

test('a new device that makes a note and edits it before its first feed: both are applied, with line null', async()=>{
  const {w, a}=await pair()
  const made=await a.send({op:'create', fields:{text:'first'}}, {id:'n9', line:null})
  const typed=await a.type('first', 'first, more', {id:'n9', line:null})
  assert.deepEqual([outcome(made), outcome(typed)], ['applied','applied'])
  assert.equal(text(w, 'n9'), 'first, more')
})

test('a repeat gets the stored answer with the line of the workspace as it is now, and a resolve that was answered held is answered held again', async()=>{
  const {w, a, b, h}=await conflict()
  const request=a.request({op:'resolve', held:h, choice:'restore'}, {on:{...whole(w.note()), text:'other'}})
  const first=await a.submit(request)
  assert.equal(outcome(first), 'held')
  await b.type(TB, T0)
  assert.deepEqual(await a.submit(request), first)
  await w.restored('r1')
  assert.deepEqual(await a.submit(request), {...first, line:'r1'})
})

test('the same held text saved twice names one open row, and two held deletes of one device are one row', async()=>{
  {
    const {w, a, h}=await conflict()
    const again=await a.type(T0, TA)
    assert.equal(again.held, h)
    const typed=await a.type(TA, TA)
    assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text]), [[typed.held, TA]])
  }
  const {w, a, b}=await pair()
  const seen=whole(w.note())
  await b.edit({title:'B'}, {title:null})
  const one=await a.remove(seen), two=await a.remove(seen)
  assert.equal(two.held, one.held)
  assert.equal(w.open().length, 1)
})

test('a delete closes no held edit: the held text still asks after the note was deleted and brought back', async()=>{
  for(const made of ['on the present note', 'on the held text']){
    const {w, a, b, h}=await conflict()
    // on the held text: the delete follows it, and with the note back where that text was typed JOINED writes the tombstone
    if(made==='on the held text') await b.type(TB, T0)
    const before=text(w)
    const on=made==='on the held text' ? {...whole(w.note()), text:TA} : whole(w.note())
    assert.equal(outcome(await a.remove(on)), 'applied', made)
    assert.equal(w.note().status, 'deleted')
    assert.equal(w.held(h).closed, null)
    await a.send({op:'restore'}, {on:{status:'deleted'}})
    assert.deepEqual(w.open().map(r=>r.id), [h])
    assert.equal(text(w), before)
  }
})

test('a row of the feed says its line and the n of the newest row of edits that brings it, also where the answer was cut, and a snapshot says the ancestry of the line', async()=>{
  const w=await world()
  const a=await w.device('a')
  const make=(id, line)=>a.send({op:'create', fields:{text:id}}, {id, line})
  await make('first', 'first')
  await make('second', 'first')
  const ancestry=[{line:'first', until:2}]
  await w.restored('r1', ancestry)
  for(let i=0; i<210; i++) await make('more-'+i, 'r1')
  await a.type('second', 'second again', {id:'second', line:'r1'})
  const cut=await a.feed(1, 'r1')
  assert.equal(cut.rows.length, 200)
  assert.equal(cut.next, 201)
  assert.deepEqual([cut.rows[0].id, cut.rows[0].n, cut.rows[0].line], ['second', 213, 'r1'])
  const rest=await a.feed(cut.next, 'r1')
  assert.equal(rest.next, 213)
  assert.equal(rest.rows.length, 12)
  const snapshot=await a.feed(0, 'r1')
  assert.deepEqual(snapshot.ancestry, ancestry)
  assert.equal(snapshot.rows.length, 212)
  assert.deepEqual(snapshot.rows.filter(r=>r.id==='first').map(r=>[r.n, r.line]), [[1, 'first']])
})

test('a deletion pauses the open uploads of the note in the same append, and what is too large is invalid_input', async()=>{
  const {w, a}=await pair()
  const upload={id:'u1', workspace, account, device:'a', note:'n1', file:'f1', name:'x', mime:'audio/webm', size:1,
    raw:'r', pieces:1, got:[null], state:'open', reason:null, anchor:null}
  await w.write([{table:'uploads', id:'u1', value:upload}])
  const appends=w.store.counts().appends
  await a.remove()
  assert.equal(w.store.counts().appends, appends+1)
  assert.deepEqual([w.view.row('uploads','u1').state, w.view.row('uploads','u1').reason], ['paused','note_deleted'])
  const large='x'.repeat(500_000)
  assert.equal(outcome(await a.type(T0, large)), 'invalid_input')
  assert.equal(outcome(await a.type(large, T0)), 'invalid_input')
  assert.equal(outcome(await a.send({op:'edit', fields:{secret:1}}, {on:{}})), 'invalid_input')
  assert.equal(outcome(await a.send({op:'edit', fields:{pinned:'yes'}}, {on:{}})), 'invalid_input')
})

test('a note that a new device made is pinned and deleted before its first feed, on what that copy holds: both are applied', async()=>{
  const {w, a}=await pair()
  await a.send({op:'create', fields:{text:'first'}}, {id:'n9', line:null})
  const pinned=await a.send({op:'edit', fields:{pinned:true}}, {id:'n9', on:{pinned:null}, line:null})
  assert.equal(outcome(pinned), 'applied')
  const gone=await a.send({op:'delete'}, {id:'n9', on:{status:'known', title:null, text:'first', pinned:true}, line:null})
  assert.equal(outcome(gone), 'applied')
  assert.equal(w.note('n9').status, 'deleted')
})

test('a second delete that carries a held text which the first held delete lacks gets a row of its own', async()=>{
  const {w, a, b}=await pair()
  const seen=whole(w.note())
  await b.type(T0, TB)
  const first=await a.remove(seen), typed=await a.type(T0, TA)
  const second=await a.remove({...whole(w.note()), text:TA})
  assert.deepEqual([outcome(first), outcome(typed), outcome(second)], ['held','held','held'])
  assert.notEqual(second.held, first.held)
  assert.equal(w.held(typed.held).closed, 'followed')
  assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text]).sort(), [[first.held, undefined], [second.held, TA]].sort())
})

test('submit with kind media answers invalid_input', async()=>{
  const {w, a}=await pair()
  const request={...a.request({op:'delete'}, {id:'m1', on:{status:'known'}}), kind:'media'}
  assert.deepEqual(await a.submit(request), {ok:false, code:'invalid_input'})
  assert.equal(w.view.rows('edits').length, 0)
})

test('a feed of the leaving device during remove answers not_connected, and that device opens nothing that is written after the removal', async()=>{
  const {w, a, b}=await pair()
  const removing=w.ws.remove('a')
  const during=await Promise.all([a.feed(), a.type(T0, TA), w.ws.acknowledge(a.channel, 1),
    w.ws.enrol({device:'a', publicKey:a.pair.publicKey, via:'direct'})])
  assert.deepEqual(during.map(answer=>answer.code), Array(4).fill('not_connected'))
  assert.deepEqual(await removing, {ok:true})
  const {keyVersion, envelope, state}=w.view.row('replicas', 'a')
  assert.deepEqual([keyVersion, envelope, state], [1, a.enrolled.envelope, 'removed'])
  await b.type(T0, TB)
  const later=await b.feed()
  const {table, id, revision, box}=later.rows[0]
  await assert.rejects(open(await a.key({}), [account, workspace, table, id, revision, later.keyVersion],
    Buffer.from(box, 'base64url')), /box_refused/)
  // Removed, it may be enrolled again.
  assert.equal((await w.ws.enrol({device:'a', publicKey:a.pair.publicKey, via:'direct'})).ok, true)
})

test('a remove whose append fails lifts the mark, and the device is served again', async()=>{
  const {w, a}=await pair()
  w.store.fault({when:'before'})
  assert.equal((await w.ws.remove('a')).code, 'coordinator_offline')
  const answer=await a.feed()
  assert.deepEqual([answer.ok, answer.keyVersion], [true, 2])
  assert.equal(outcome(await a.type(T0, TA)), 'applied')
})

test('a held row whose note has no row is not shown to a relay replica', async()=>{
  const {w, a}=await pair()
  const relay=await w.device('r', 'relay')
  const {held}=await a.type('canary', 'canary two', {id:'gone'})
  assert.equal((await a.feed()).rows.some(r=>r.table==='held' && r.id===held), true)
  for(const answer of [await relay.feed(), await relay.feed(1, 'first')])
    assert.equal(answer.rows.some(r=>r.table==='held'), false)
  // Nor may it be chosen there, which would copy its text into a note that the relay reads.
  for(const choice of ['restore','new','discard'])
    assert.deepEqual(await relay.resolve(held, choice, {id:'gone', on:null}), {ok:false, code:'not_found'})
  assert.equal(w.held(held).closed, null)
})

test('a text or a title in on that is no string is invalid_input', async()=>{
  const {w, a}=await pair()
  for(const on of [{text:5}, {text:['one']}, {title:{}}, {title:false}])
    assert.equal(outcome(await a.send({op:'edit', fields:{pinned:true}}, {on})), 'invalid_input', JSON.stringify(on))
  assert.equal(outcome(await a.send({op:'edit', fields:{text:5}}, {on:{text:T0}})), 'invalid_input')
  assert.equal(outcome(await a.send({op:'edit', fields:{title:5}}, {on:{title:null}})), 'invalid_input')
  assert.equal(w.view.rows('edits').length, 0)
  // A field that the row lacks stands in on as null.
  assert.equal(outcome(await a.edit({title:'Plan'}, {title:null})), 'applied')
})

test('a restore that names fields over a newer body is judged as an edit: where it is held the body stays and the differing fields stand in an open held row with on null (R2)', async()=>{
  const {w, a, b}=await pair()
  await b.type(T0, TB)
  await b.remove()
  const back=await a.send({op:'restore', fields:{text:TA, pinned:true}}, {on:{status:'deleted'}})
  assert.equal(outcome(back), 'applied')
  assert.deepEqual([w.note().status, text(w), w.note().body.pinned], ['known', TB, false])
  assert.deepEqual(w.open().map(r=>[r.id, r.change, r.on]), [[back.held, {op:'edit', fields:{text:TA, pinned:true}}, null]])
  // A restore that names what that body holds asks nothing.
  await b.remove()
  const again=await a.send({op:'restore', fields:{text:TB}}, {on:{status:'deleted'}})
  assert.deepEqual([outcome(again), again.held, text(w)], ['applied', null, TB])
})

test('a field that a held change names and its on lacks stays missing in the on of the joined row (R3)', async()=>{
  const {w, a}=await pair()
  await w.seed('n1', T0, {title:'Plan'})
  const restore=()=>a.send({op:'restore', fields:{title:'Plan A'}}, {on:{status:'deleted'}})
  // What the copy of the device shows, with its own title.
  const shown={...whole(w.note()), title:'Plan A'}
  assert.equal(outcome(await restore()), 'held')
  const gone=await a.remove(shown)
  assert.equal(outcome(gone), 'held')
  assert.equal(Object.hasOwn(w.held(gone.held).on, 'title'), false)
  assert.equal(outcome(await restore()), 'held')
  assert.equal(w.note().title, 'Plan')
  assert.deepEqual(w.open().map(r=>r.change.fields.title), ['Plan A'])
})

test('an edit that names a field of a held change without having it in on is not taken as made on the held text (R4)', async()=>{
  const {w, a, b}=await pair()
  await b.edit({title:'Plan B', text:TB}, {title:null, text:T0})
  await a.edit({title:'Plan A'}, {title:null})
  const both=await a.type(T0, TA)
  const six=T0+'six from A\n'
  const answer=await a.edit({title:'Plan A', text:six}, {title:'Plan A'})
  assert.equal(outcome(answer), 'held')
  assert.equal(w.held(both.held).closed, null)
  assert.deepEqual(w.open().map(r=>r.change.fields.text).sort(), [TA, six].sort())
})

test('new from a held delete that names a field makes a note with it, the other fields from the note or from the body before the deletion, and is invalid_input where it names none (R6)', async()=>{
  for(const deleted of [false, true]){
    const {w, a, b}=await pair()
    await b.edit({title:'Plan B', text:TB, pinned:true}, {title:null, text:T0, pinned:false})
    await a.type(T0, TA)
    const gone=await a.remove({...whole(w.note()), text:TA})
    assert.deepEqual(w.held(gone.held).change, {op:'delete', fields:{text:TA}})
    if(deleted) await b.remove()
    assert.equal(outcome(await a.resolve(gone.held, 'new')), 'applied')
    const made=w.note('new-1')
    assert.deepEqual([made.title, made.body.text, made.body.pinned, made.status], ['Plan B', TA, true, 'known'])
    assert.equal(w.held(gone.held).closed, 'new')
  }
  const {w, a, b}=await pair()
  await b.type(T0, TB)
  const gone=await a.remove({...whole(w.note()), text:T0})
  assert.equal(outcome(await a.resolve(gone.held, 'new')), 'invalid_input')
  assert.equal(w.held(gone.held).closed, null)
})

// A line that only the device has, and the delete of the note from the line of a lost host.
const kept=T0+'six from A\n'
const lostDelete={status:'known', title:'Mine', text:kept, pinned:false}
async function lost(){
  const at=await pair()
  await at.w.restored('r1')
  const gone=await at.a.remove(lostDelete)
  assert.equal(outcome(gone), 'held')
  return {...at, gone, h:gone.held}
}
const openChanges=w=>w.open().map(r=>[r.change.op, r.change.fields, r.on])

test('a delete of another line that is held carries the title and the text of its on where they differ from the note, has on null, and new makes a note with them. One of the workspace\'s own line keeps its on and carries nothing', async()=>{
  const {w, a, h}=await lost()
  assert.deepEqual(openChanges(w), [['delete', {title:'Mine', text:kept}, null]])
  assert.equal(outcome(await a.resolve(h, 'new')), 'applied')
  assert.deepEqual([w.note('new-1').title, text(w, 'new-1')], ['Mine', kept])
  // What equals the note, and what is null, is left out.
  const same=await a.remove({status:'known', title:null, text:kept})
  assert.deepEqual(w.held(same.held).change.fields, {text:kept})
  const fresh=await lost()
  await fresh.w.write([{table:'held', id:fresh.h, value:null}])
  const own=await fresh.a.remove(lostDelete, {line:'r1'})
  assert.deepEqual([fresh.w.held(own.held).change.fields, fresh.w.held(own.held).on], [{}, lostDelete])
})

test('an undo of a note that the choice restore of a held delete deleted: the note is back, and the text that the question carried stands in an open held row as an edit with on null. The same where that choice was answered with already', async()=>{
  for(const expected of ['applied','already']){
    const {w, a, b, h}=await lost()
    if(expected==='already') await b.remove(null, {line:'r1'})
    assert.equal(outcome(await a.resolve(h, 'restore')), expected)
    assert.equal(w.held(h).closed, 'restore')
    const back=await a.send({op:'restore'}, {on:{status:'deleted'}, line:'r1'})
    assert.equal(outcome(back), 'applied')
    assert.deepEqual([w.note().status, text(w)], ['known', T0])
    assert.deepEqual(openChanges(w), [['edit', {title:'Mine', text:kept}, null]], expected)
    assert.equal(back.held, w.open()[0].id)
  }
  // Two that carried the same make one row, and two that differ make two.
  for(const second of [kept, kept+'seven\n']){
    const {w, a, h}=await lost()
    const other=await a.remove({...lostDelete, text:second}, {line:'older'})
    await a.resolve(h, 'restore')
    if(other.held!==h) await a.resolve(other.held, 'restore')
    const back=await a.send({op:'restore'}, {on:{status:'deleted'}, line:'r1'})
    const rows=w.open()
    assert.deepEqual(rows.map(r=>r.change.fields.text).sort(), [...new Set([kept, second])])
    assert.equal(new Set(rows.map(r=>r.id)).size, rows.length)
    assert.ok(rows.some(r=>r.id===back.held))
  }
})

test('a restore that follows an open held delete with a text: the row is closed as followed, and the text stands in the open row that takes its place', async()=>{
  for(const deleted of [false, true]){
    const {w, a, b, h}=await lost()
    if(deleted) await b.remove(null, {line:'r1'})
    const back=await a.send({op:'restore'}, {on:{status:'deleted'}, line:'r1'})
    assert.equal(w.held(h).closed, 'followed')
    assert.deepEqual(w.open().map(r=>[r.id, r.change.fields.text]), [[back.held, kept]], String(deleted))
    assert.equal(w.note().status, 'known')
  }
})

test('a delete of another line with the same operation again gets the first answer, although its held row carries more than was sent', async()=>{
  const {w, a, b}=await pair()
  await w.restored('r1')
  const request=a.request({op:'delete'}, {on:lostDelete})
  const first=await a.submit(request)
  assert.deepEqual(w.held(first.held).change.fields, {title:'Mine', text:kept})
  await b.type(T0, kept, {line:'r1'})
  assert.deepEqual(await a.submit(request), first)
  assert.equal(w.view.rows('held').length, 1)
})
