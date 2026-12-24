import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join as pathJoin } from 'node:path'
import { test } from 'node:test'
import { contractVersion, moves } from '../hub/engine-contract.js'
import { openJournal } from '../hub/engine-journal.js'
import { createWorkspace } from '../hub/workspace.js'
import { join } from '../hub/workspace-pages.js'
import { textAt } from '../hub/workspace-texts.js'
import { indexBlocks, stored } from '../web/note-blocks.js'
import { createUploads } from '../hub/workspace-uploads.js'
import { deviceKeys, open, unwrap } from '../web/workspace-crypto.js'
import { clock as scripted } from './simulator/clock.js'
import { createStore } from './simulator/store.js'

const account='acct-1', workspace='ws-1', member='acct-2'
const T0='one\ntwo\nthree\nfour\nfive\n'
const owner={kind:'owner', id:'none', label:'none'}

async function world({texts=true}={}){
  const clock=scripted({at:1000}), store=createStore({clock})
  const versions=[new Uint8Array(32).fill(1)]
  const keys={current:()=>({version:versions.length, key:versions.at(-1)}), at:v=>versions[v-1]??null,
    next:async()=>{ versions.push(new Uint8Array(32).fill(versions.length+1)); return keys.current() }}
  let ids=0
  const head={epoch:1, workspace, account, run:null, step:null, operation:null,
    requester:{kind:'coordinator', id:'m-0', account, machine:'m-0', grant:'none', origin:'none'}}
  const w={clock, store, keys}
  w.boot=()=>{
    w.journal=openJournal({store, clock, moves, versions:[contractVersion, contractVersion-1]})
    w.ws=createWorkspace({journal:w.journal, clock, newId:()=>'new-'+(++ids), workspace, account, keys, head, limits:{}})
    w.view=w.journal.view
  }
  w.boot()
  w.write=changes=>w.journal.transact(()=>({changes}))
  w.note=(id='n1')=>w.view.row('notes', id)
  w.text=(id='n1')=>w.note(id).body.text
  w.open=(id='n1')=>w.view.rows('held').filter(row=>row.item===id && !row.closed)
  w.seed=(id='n1', text=T0, extra={})=>w.write([{table:'notes', id, value:noteRow(id, text, extra)}])
  w.device=async (name, via='direct')=>{
    const pair=await deviceKeys()
    const enrolled=await w.ws.enrol({device:name, publicKey:pair.publicKey, via})
    const channel={device:name, account, workspace}
    let ops=0, envelope=enrolled.envelope
    const d={channel,
      request:(change, {id='n1', on=null, kind='note', operation}={})=>
        ({operation:operation??name+'-'+(++ops), kind, id, base:null, change, on, line:'first'}),
      send:(change, options)=>w.ws.submit(channel, d.request(change, options)),
      edit:(fields, on, options={})=>d.send({op:'edit', fields}, {on, ...options}),
      type:(from, to, options)=>d.edit({text:to}, {text:from}, options),
      feed:(more={})=>w.ws.feed(channel, {cursor:0, line:'first', ...more}),
      key:async answer=>unwrap({envelope:answer.envelope??envelope, workspace, publicKey:pair.publicKey, privateKey:pair.privateKey}),
      async unbox(answer, entry){
        const bytes=await open(await d.key(answer), [account, workspace, entry.table, entry.id, entry.revision, answer.keyVersion],
          Buffer.from(entry.box, 'base64url'))
        return JSON.parse(Buffer.from(bytes).toString())
      }}
    return d
  }
  return w
}

function noteRow(id, text, extra={}){
  const {title=null, body={}, ...rest}=extra
  return {kind:'note', id, revision:1, title, account, workspace, author:owner, draftedBy:null, withheld:false,
    restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none', status:'known', operation:null, digest:null,
    body:{text, diagrams:[], published:null, files:[], pinned:false, draft:false, createdAt:1, updatedAt:1, ...body}, ...rest}
}
function mediaRow(id, note, body={}){
  return {kind:'media', id, revision:1, title:'take.webm', account, workspace, author:owner, draftedBy:null, withheld:false,
    restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none', status:'known', operation:null, digest:null,
    body:{type:'audio/webm', transcript:null, sha:'a'.repeat(64), name:'take.webm', note, ...body}}
}
const whole=note=>{
  const {createdAt, updatedAt, was, ...body}=note.body
  return {status:note.status, title:note.title, ...body}
}
const outcome=answer=>answer.ok ? answer.outcome : answer.code
const hex=value=>createHash('sha256').update(value).digest('hex')
const long=(count, word='para')=>Array.from({length:count}, (_,i)=>`${word} ${i} ${'x'.repeat(220)}\n\n`).join('')
async function pair(text){
  const w=await world()
  await w.seed('n1', text)
  return {w, a:await w.device('a'), b:await w.device('b')}
}
async function pages(device, request, bytes, between){
  const joined=join(), seen=[]
  let more=null
  for(let i=0;;i++){
    const page=await device.feed({...request, bytes, more})
    assert.equal(page.ok, true)
    seen.push(page)
    const rows=joined.add(page)
    if(!page.more){ assert.ok(rows, 'the pages did not join'); return {rows, seen} }
    more=page.more
    await between?.(i, page)
    assert.ok(i<500)
  }
}

test('edit a published note as a draft, twice, then publish: the published copy is the body before the first edit, and is gone after', async()=>{
  const {w, a}=await pair()
  await a.edit({text:'first draft\n', draft:true}, {text:T0, draft:false})
  const published=w.note().body.published
  assert.equal(published.revision, 1)
  assert.equal(published.sha, 'sha256:'+hex(T0))
  const copy=JSON.parse(w.view.text(published.held).text)
  assert.equal(copy.text, T0)
  await a.edit({text:'second draft\n', draft:true}, {text:'first draft\n', draft:true})
  assert.deepEqual(w.note().body.published, published)
  const answer=await a.send({op:'publish', fields:{text:'second draft\n', draft:false}}, {on:{text:'second draft\n', draft:true}})
  assert.equal(outcome(answer), 'applied')
  assert.equal(w.note().body.published, null)
  assert.equal(w.note().body.draft, false)
})

test('the first draft edit keeps the published copy under a text_ ID of its own beside the prev_ row of that edit, in one append, and a second draft edit leaves both as they are', async()=>{
  const {w, a}=await pair()
  const before=w.store.counts().appends
  const request=a.request({op:'edit', fields:{text:'draft\n', draft:true}}, {on:{text:T0, draft:false}})
  await w.ws.submit(a.channel, request)
  assert.equal(w.store.counts().appends, before+1)
  const held=w.note().body.published.held
  assert.match(held, /^text_/)
  const kept=[w.view.text(held), w.view.text('prev_'+request.operation)]
  assert.equal(JSON.parse(kept[1].text).text, T0)
  await a.edit({text:'draft 2\n', draft:true}, {text:'draft\n', draft:true})
  assert.deepEqual([w.view.text(held), w.view.text('prev_'+request.operation)], kept)
  assert.equal(w.note().body.published.held, held)
})

test('publish of a text that is not the present one is judged as an edit and overwrites nothing', async()=>{
  const {w, a, b}=await pair()
  await a.edit({text:'draft\n', draft:true}, {text:T0, draft:false})
  await b.type('draft\n', 'from B\n')
  const answer=await a.send({op:'publish', fields:{text:'mine\n', draft:false}}, {on:{text:'draft\n', draft:true}})
  assert.equal(outcome(answer), 'held')
  assert.equal(w.text(), 'from B\n')
  assert.ok(w.note().body.published)
  const restored=await a.send({op:'resolve', held:answer.held, choice:'restore'}, {on:whole(w.note())})
  assert.equal(outcome(restored), 'applied')
  assert.equal(w.text(), 'mine\n')
  assert.equal(w.note().body.published, null)
})

test('unpublish takes the published copy away and keeps a draft', async()=>{
  const {w, a}=await pair()
  await a.edit({text:'draft\n', draft:true}, {text:T0, draft:false})
  assert.equal(outcome(await a.send({op:'unpublish', fields:{draft:true}}, {on:{draft:true}})), 'applied')
  assert.equal(w.note().body.published, null)
  assert.equal(w.note().body.draft, true)
  assert.equal(outcome(await a.send({op:'publish', fields:{text:'x'}}, {on:{}})), 'invalid_input')
})

test('an edit in one block of 200: 199 keep ID and revision. A merge, a restore, a resolve and an import too', async()=>{
  const w=await world()
  const a=await w.device('a'), b=await w.device('b')
  const text=long(200)
  await a.send({op:'create', fields:{text}}, {on:null})
  assert.equal(w.note().body.blocks.length, 200)
  const kept=(before, changed)=>{
    const now=new Map(w.note().body.blocks.map(([id,revision])=>[id,revision]))
    assert.equal(before.filter(([id,revision])=>now.get(id)===revision).length, 200-changed)
  }
  const step=async (changed, act)=>{
    const before=w.note().body.blocks
    await act()
    kept(before, changed)
  }
  const one=text.replace('para 7 ', 'PARA 7 ')
  await step(1, ()=>a.type(text, one))
  // A merge: B wrote block 100 on the text before A's edit.
  const two=one.replace('para 100 ', 'PARA 100 ')
  await step(1, async()=>assert.equal(outcome(await b.type(text, text.replace('para 100 ', 'PARA 100 '))), 'merged'))
  assert.equal(w.text(), two)
  // A restore, after a deletion.
  const before=w.note().body.blocks
  await a.send({op:'delete'}, {on:whole(w.note())})
  await a.send({op:'restore', fields:{text:two.replace('para 3 ', 'PARA 3 ')}}, {on:{status:'deleted', text:two}})
  assert.equal(w.note().status, 'known')
  kept(before, 1)
  // A resolve of a held edit.
  const now=w.text()
  await b.type(now, now.replace('para 5 ', 'B 5 '))
  const held=await a.type(now, now.replace('para 5 ', 'A 5 '))
  assert.equal(outcome(held), 'held')
  await step(1, ()=>a.send({op:'resolve', held:held.held, choice:'restore'}, {on:whole(w.note())}))
  // An import: the row arrives with blocks of its own, under other IDs.
  let made=0
  const blocks=stored(indexBlocks(text, {newId:()=>'i'+made++, revision:1}))
  await w.write([{table:'notes', id:'n2', value:noteRow('n2', text, {body:{blocks}})}])
  await a.type(text, one, {id:'n2'})
  const now2=new Map(w.note('n2').body.blocks.map(([id,revision])=>[id,revision]))
  assert.equal(blocks.filter(([id,revision])=>now2.get(id)===revision).length, 199)
})

test("a person's transcript stands after an engine result, which is a proposal", async()=>{
  const {w, a}=await pair()
  await w.write([{table:'media', id:'m1', value:mediaRow('m1', 'n1')}])
  const engine={file:'m1', key:'k1', engine:'mac', language:'en', state:'ready', segments:[{from:0, to:1, text:'heard'}]}
  await w.ws.transcribed({...engine, state:'running', text:null})
  assert.equal(w.view.row('media','m1').body.speech.state, 'running')
  await w.ws.transcribed({...engine, text:'heard'})
  assert.equal(w.view.row('media','m1').body.transcript, 'heard')
  assert.equal(outcome(await a.edit({transcript:'typed'}, {transcript:'heard'}, {id:'m1', kind:'media'})), 'applied')
  assert.equal(w.view.row('media','m1').body.speech.source, 'person')
  await w.ws.transcribed({...engine, key:'k2', text:'heard again'})
  const media=w.view.row('media','m1')
  assert.equal(media.body.transcript, 'typed')
  assert.equal(media.body.speech.source, 'person')
  assert.equal(media.body.speech.proposal.key, 'k2')
  assert.equal(w.view.text(media.body.speech.proposal.text).text, 'heard again')
  const feed=await a.feed()
  assert.ok(feed.rows.some(row=>row.table==='media' && row.id==='m1'))
  await a.edit({name:'Renamed.webm'}, {name:'take.webm'}, {id:'m1', kind:'media'})
  assert.equal(w.view.row('media','m1').title, 'Renamed.webm')
})

test('submitLocal and submit with the same change give the same outcomes over 500 seeded pairs', async()=>{
  let seed=7
  const random=n=>(seed=(seed*48271)%2147483647)%n
  const one=await world(), two=await world()
  await one.seed(); await two.seed()
  const a=await one.device('a'), b=await one.device('b')
  const local={account, kind:'note'}
  const words=['one\n','two\n','one\ntwo\n','x\n', T0]
  for(let i=0;i<500;i++){
    const id=random(4)===0 ? 'n'+(1+random(3)) : 'n1'
    const present=one.note(id)
    const from=random(3)===0 ? words[random(words.length)] : present?.body.text??''
    const to=words[random(words.length)]
    const op=['edit','edit','edit','create','delete','restore'][random(6)]
    const change=op==='delete' ? {op} : {op, fields:op==='restore' ? {} : {text:to}}
    const on=op==='create' ? null : op==='delete' ? (present ? {...whole(present), text:from} : null)
      : op==='restore' ? {status:'deleted'} : {text:from}
    const request={operation:'p'+i, id, base:null, change, on}
    const from_=random(2)===0 ? a.channel : b.channel
    const first=await one.ws.submit(from_, {...request, kind:'note', line:null})
    const second=await two.ws.submitLocal({...local, device:from_.device, ...request})
    assert.deepEqual([second.ok, second.outcome, second.code, second.revision, second.n, second.held],
      [first.ok, first.outcome, first.code, first.revision, first.n, first.held], 'pair '+i)
  }
  const shape=w=>w.view.rows('notes').map(row=>[row.id, row.status, row.revision, row.body.text])
  assert.deepEqual(shape(two), shape(one))
})

test('a repeat after a restart: one revision, one receipt', async()=>{
  const {w, a}=await pair()
  const request=a.request({op:'edit', fields:{text:'after\n'}}, {on:{text:T0}})
  const first=await w.ws.submit(a.channel, request)
  await w.journal.close()
  w.boot()
  assert.deepEqual(await w.ws.submit(a.channel, request), first)
  assert.equal(w.note().revision, 2)
  assert.equal(w.view.rows('edits').length, 1)
})

test('a delete, restore and publish with the text in a cut feed', async()=>{
  const {w, a}=await pair('start\n')
  const text=long(40)
  await a.edit({text, draft:true}, {text:'start\n', draft:false})
  await a.send({op:'delete'}, {on:whole(w.note())})
  await a.send({op:'restore'}, {on:{status:'deleted'}})
  await a.send({op:'publish', fields:{text, draft:false}}, {on:{text, draft:true}})
  const {rows, seen}=await pages(a, {}, 2000)
  assert.ok(seen.length>3)
  const entry=rows.find(row=>row.table==='notes' && row.id==='n1')
  const note=await a.unbox(seen.at(-1), entry)
  assert.equal(note.body.text, text)
  assert.equal(note.body.published, null)
})

test('withhold true: a relay replica gets box null for a note it has, and a direct one keeps it. free brings the note back. The revision is the same, and a note that was always withheld leaves no trace for the relay', async()=>{
  const w=await world()
  await w.seed()
  await w.write([{table:'media', id:'m1', value:mediaRow('m1', 'n1')}])
  const relay=await w.device('r', 'relay'), direct=await w.device('d')
  await w.ws.submitLocal({account, device:'local', operation:'new-hidden', kind:'note', id:'hidden', base:null,
    change:{op:'create', fields:{text:'secret'}}, on:null, withheld:true})
  let at=(await relay.feed()).next
  assert.ok((await relay.feed()).rows.every(row=>row.id!=='hidden'))
  assert.equal(outcome(await w.ws.submitLocal({account, device:'local', operation:'e1', kind:'note', id:'hidden', base:1,
    change:{op:'edit', fields:{text:'secret 2'}}, on:{text:'secret'}})), 'applied')
  assert.ok((await relay.feed({cursor:at})).rows.every(row=>row.id!=='hidden'))
  const seen=await relay.feed()
  await w.ws.withhold({account, held:['n1','nothing'], free:[]})
  const gone=await relay.feed({cursor:seen.next})
  const found=id=>gone.rows.find(row=>row.id===id)
  assert.deepEqual([found('n1').box, found('n1').revision, found('m1').box], [null, 0, null])
  assert.equal(found('hidden'), undefined)
  const kept=(await direct.feed({cursor:seen.next})).rows.find(row=>row.id==='n1')
  assert.equal((await direct.unbox(await direct.feed(), kept)).body.text, T0)
  assert.equal(w.note().revision, 1)
  const before=w.view.rows('edits').length
  await w.ws.withhold({account, held:['n1'], free:[]})
  assert.equal(w.view.rows('edits').length, before)
  await w.ws.withhold({account, held:[], free:['n1']})
  const back=await relay.feed({cursor:gone.next})
  assert.ok(back.rows.find(row=>row.id==='n1').box)
  assert.equal(w.note().revision, 1)
})

test('submitLocal on a visible note with withheld true: text and mark in one append', async()=>{
  const {w}=await pair()
  const relay=await w.device('r', 'relay'), a=await w.device('a')
  await a.edit({title:'first'}, {title:null})
  const at=(await relay.feed()).next
  const before=w.store.counts().appends
  const answer=await w.ws.submitLocal({account, device:'local', operation:'l1', kind:'note', id:'n1', base:2,
    change:{op:'edit', fields:{text:'mine\n'}}, on:{text:T0}, withheld:true})
  assert.equal(outcome(answer), 'applied')
  assert.equal(w.store.counts().appends, before+1)
  assert.deepEqual([w.note().withheld, w.text()], [true, 'mine\n'])
  const [row]=(await relay.feed({cursor:at})).rows
  assert.deepEqual([row.id, row.box, row.revision], ['n1', null, 0])
})

test('exact true with an old base: stale_revision and nothing is written, no held row either', async()=>{
  const {w}=await pair()
  const before=w.store.counts().appends
  const answer=await w.ws.submitLocal({account, device:'local', operation:'l1', kind:'note', id:'n1', base:0,
    change:{op:'edit', fields:{text:'x'}}, on:{text:'old'}, exact:true})
  assert.deepEqual(answer, {ok:false, code:'stale_revision'})
  assert.equal(w.store.counts().appends, before)
  assert.deepEqual([w.view.rows('held'), w.view.rows('edits')], [[], []])
})

test('a deletion with a reserved upload: it stays reserved with note_deleted, and its anchor moved with each edit before', async()=>{
  const {w, a}=await pair()
  const uploads=createUploads({journal:w.journal, clock:w.clock, workspace, account,
    folder:pathJoin(tmpdir(), 'luma-never-written'), keys:w.keys})
  const begun=await uploads.begin(a.channel, {upload:'u1', file:'f1', note:'n1', name:'take.webm', mime:'audio/webm',
    size:null, raw:null, pieces:null, anchor:8, sound:true, block:'blk'})
  assert.equal(begun.state, 'reserved')
  const one='zero\n'+T0
  await a.type(T0, one)
  assert.equal(w.view.row('uploads','u1').anchor, 13)
  const two='more\n'+one
  await a.type(one, two)
  assert.equal(w.view.row('uploads','u1').anchor, 18)
  await a.send({op:'delete'}, {on:whole(w.note())})
  const upload=w.view.row('uploads','u1')
  assert.deepEqual([upload.state, upload.reason, upload.anchor], ['reserved', 'note_deleted', 18])
  await a.send({op:'restore'}, {on:{status:'deleted'}})
  assert.equal(w.view.row('uploads','u1').anchor, 18)
})

test('a row larger than a page: the parts of its box from one call after the other are one ciphertext that opens. A held row that changes between them is brought whole by the next feed', async()=>{
  const {w, a, b}=await pair()
  await b.type(T0, 'B '+long(20)+'\n')
  const held=await a.type(T0, 'A '+long(20))
  assert.equal(outcome(held), 'held')
  let changed=false
  const {rows, seen}=await pages(a, {}, 1500, async(_, page)=>{
    const last=page.rows.at(-1)
    if(!changed && last.table==='held' && last.slice){
      changed=true
      await b.send({op:'resolve', held:held.held, choice:'discard'}, {on:whole(w.note())})
    }
  })
  assert.ok(changed)
  const row=await a.unbox(seen[0], rows.find(entry=>entry.table==='held'))
  assert.equal(row.closed, null)
  assert.equal((await a.unbox(seen[0], rows.find(entry=>entry.table==='notes'))).body.text, w.text())
  const next=await a.feed({cursor:seen[0].next})
  assert.equal((await a.unbox(next, next.rows.find(entry=>entry.table==='held'))).closed, 'discard')
})

test('kept boxes: at most 4 for a replica and 16 in all, none after 10 minutes, after a removal of the device or after a new key, and a page from 0 of a row that changed under the same revision seals anew', async()=>{
  const w=await world()
  for(let i=0;i<5;i++) await w.seed('n'+i, long(20))
  const devices=[]
  for(let i=0;i<5;i++) devices.push(await w.device('d'+i))
  // The first part of one note, and the part that a page takes from it now.
  const first=async(d, id, more=null)=>{
    // The place behind the row before this one.
    const after=more ?? {next:0, after:id==='n0' ? ['media','z'] : ['notes','n'+(Number(id[1])-1)], at:0, revision:1}
    const page=await d.feed({bytes:600, more:after})
    assert.equal(page.rows[0].id, id)
    return page.rows[0].box
  }
  const same=async(d, id)=>await first(d, id)===await first(d, id)
  const kept=await first(devices[0], 'n0')
  assert.equal(await first(devices[0], 'n0'), kept)
  for(const id of ['n1','n2','n3','n4']) await first(devices[0], id)
  assert.notEqual(await first(devices[0], 'n0'), kept)
  // 16 in all: the sixteenth box beside one keeps it, the seventeenth pushes it out.
  for(const [others,stays] of [[[4,4,4,3],true], [[4,4,4,4],false]]){
    await w.clock.advance(10*60*1000+1)
    const oldest=await first(devices[0], 'n0')
    for(const [i,count] of others.entries()) for(const id of ['n0','n1','n2','n3'].slice(0,count)) await first(devices[i+1], id)
    assert.equal(await first(devices[0], 'n0')===oldest, stays)
  }
  const timed=await first(devices[0], 'n0')
  await w.clock.advance(10*60*1000+1)
  assert.notEqual(await first(devices[0], 'n0'), timed)
  const changed=await first(devices[0], 'n1')
  await w.write([{table:'notes', id:'n1', value:{...w.note('n1'), title:'same revision'}}])
  assert.notEqual(await first(devices[0], 'n1'), changed)
  const removed=await first(devices[4], 'n0')
  await w.ws.remove('d4')
  assert.equal((await devices[4].feed({bytes:600})).code, 'not_connected')
  assert.notEqual(await first(devices[0], 'n0'), removed)
})

test('a held delete that was closed long ago and is answered a second time after a later deletion brings nothing back with the next undo', async()=>{
  const {w, a, b}=await pair()
  await b.type(T0, 'B\n')
  const gone=await a.send({op:'delete'}, {on:{...whole(w.note()), text:'A\n'}})
  assert.equal(outcome(gone), 'held')
  await a.send({op:'resolve', held:gone.held, choice:'restore'}, {on:whole(w.note())})
  await a.send({op:'restore'}, {on:{status:'deleted'}})
  const open=w.open()
  for(const row of open) await a.send({op:'resolve', held:row.id, choice:'discard'}, {on:whole(w.note())})
  await a.send({op:'delete'}, {on:whole(w.note())})
  assert.equal(outcome(await a.send({op:'resolve', held:gone.held, choice:'restore'}, {on:whole(w.note())})), 'already')
  await a.send({op:'restore'}, {on:{status:'deleted'}})
  assert.deepEqual(w.open(), [])
})

test('earlier texts are kept as spans, and textAt reads every revision of a long note', async()=>{
  const w=await world()
  const a=await w.device('a')
  let text=long(30)
  await a.send({op:'create', fields:{text}}, {on:null})
  const texts=[text]
  for(let i=0;i<40;i++){
    const next=i<30 ? text.replace(`para ${i} `, `edit ${i} `) : text.replace(`edit ${i-30} `, `again ${i} `)
    assert.equal(outcome(await a.type(text, next)), 'applied')
    text=next
    texts.push(text)
  }
  const rows=w.view.rows('texts').filter(row=>row.id.startsWith('prev_'))
  assert.ok(rows.filter(row=>row.span).length>30)
  assert.ok(rows.some(row=>!row.span))
  texts.forEach((each,i)=>assert.equal(textAt(w.view, {id:'n1', revision:i+1}).body.text, each, 'revision '+(i+1)))
})

test('aside writes previews, shares and timings alone, and an equal text writes nothing', async()=>{
  const {w}=await pair()
  assert.equal(await w.ws.aside({account, id:'previews_n1', change:()=>'[1]'}), '[1]')
  const before=w.store.counts().appends
  assert.equal(await w.ws.aside({account, id:'previews_n1', change:text=>text}), '[1]')
  assert.equal(w.store.counts().appends, before)
  assert.equal(await w.ws.aside({account, id:'previews_n1', change:()=>null}), null)
  assert.equal(w.view.text('previews_n1'), null)
  await assert.rejects(w.ws.aside({account, id:'prev_x', change:()=>'x'}))
  await assert.rejects(w.ws.aside({account:member, id:'shared_notes', change:()=>'x'}))
})

test("forget takes a removed member's rows and texts, and never the owner's", async()=>{
  const {w, a}=await pair()
  await a.type(T0, 'owner\n')
  const theirs=createWorkspace({journal:w.journal, clock:w.clock, newId:()=>'member-1', workspace, account:member,
    keys:w.keys, head:null, limits:{}})
  await theirs.submitLocal({account:member, device:'m', operation:'m1', kind:'note', id:'theirs', base:null,
    change:{op:'create', fields:{text:long(5)}}, on:null})
  await theirs.submitLocal({account:member, device:'m', operation:'m2', kind:'note', id:'theirs', base:1,
    change:{op:'edit', fields:{draft:true}}, on:{draft:null}})
  const held=w.note('theirs').body.published.held
  await w.ws.forget(member)
  assert.equal(w.note('theirs'), null)
  assert.equal(w.view.text(held), null)
  assert.equal(w.view.text('prev_m2'), null)
  assert.deepEqual(w.view.rows('edits').filter(row=>row.account===member), [])
  assert.ok(w.note())
  await assert.rejects(w.ws.forget(account))
  assert.ok(w.note())
})

// What a device sends: the copy's body as it stands, which has no blocks for a note that the device made.
const asCopied=(text, extra={})=>({status:'known', title:null, text, diagrams:[], published:null, files:[], ...extra})

test('a note that a device made offline and deletes in the same queue is deleted and not held', async()=>{
  const w=await world()
  const a=await w.device('a')
  await a.send({op:'create', fields:{text:T0}}, {on:null})
  assert.equal(outcome(await a.send({op:'delete'}, {on:asCopied(T0)})), 'applied')
  assert.deepEqual([w.note().status, w.open()], ['deleted', []])
})

test('an edit followed by a delete in one queue deletes and holds nothing', async()=>{
  const w=await world()
  const a=await w.device('a')
  await a.send({op:'create', fields:{text:T0}}, {on:null})
  const stale=w.note().body.blocks
  await a.type(T0, 'a longer text\n'+T0)
  const answer=await a.send({op:'delete'}, {on:asCopied('a longer text\n'+T0, {blocks:stale})})
  assert.equal(outcome(answer), 'applied')
  assert.deepEqual(w.open(), [])
})

test('a held transcript has both ways out: the edit again on the value that stands, or the value that stands', async()=>{
  for(const mine of [true, false]){
    const {w, a}=await pair()
    await w.write([{table:'media', id:'m1', value:mediaRow('m1', 'n1', {transcript:'stands'})}])
    const media={id:'m1', kind:'media'}
    const held=await a.edit({transcript:'typed'}, {transcript:'older'}, media)
    assert.equal(outcome(held), 'held')
    const answer=await a.edit({transcript:mine ? 'typed' : 'stands'}, {transcript:'stands'}, media)
    assert.equal(outcome(answer), mine ? 'applied' : 'already')
    assert.equal(w.view.row('held', held.held).closed, 'followed')
    assert.equal(w.view.row('media','m1').body.transcript, mine ? 'typed' : 'stands')
  }
})

test('a media edit that is answered already sets the proposal to null', async()=>{
  const {w, a}=await pair()
  const speech={source:'person', engine:null, language:null, key:null, state:'ready', segments:[], sha:null,
    proposal:{text:'text_p', key:'k'}}
  await w.write([{table:'media', id:'m1', value:mediaRow('m1', 'n1', {transcript:'mine', speech})}])
  assert.equal(outcome(await a.edit({transcript:'mine'}, {transcript:'mine'}, {id:'m1', kind:'media'})), 'already')
  assert.equal(w.view.row('media','m1').body.speech.proposal, null)
})

test('a later page of a cut feed leaves out no row when its edits now bring more than a page of 200', async()=>{
  const w=await world()
  const a=await w.device('a'), b=await w.device('b')
  await a.send({op:'create', fields:{text:'start'}}, {id:'first', on:null})
  const {next}=await a.feed()
  for(let i=0;i<150;i++) await a.send({op:'create', fields:{text:'base'}}, {id:'n'+i, on:null})
  let added=false
  const {rows}=await pages(a, {cursor:next}, 4000, async()=>{
    if(added) return
    added=true
    for(let i=0;i<60;i++){
      await b.type('base', 'from b', {id:'n'+i})
      await b.type('base', 'other', {id:'n'+i})
    }
  })
  const got=new Set(rows.filter(row=>row.table==='notes').map(row=>row.id))
  for(let i=0;i<150;i++) assert.ok(got.has('n'+i), 'n'+i)
})

// A save as the engine commits it: its products give the changed row, and recorded() adds the rest to the same append.
function engineSave(w, operation, value){
  const products={change:()=>({ok:true, changes:[{table:'notes', id:value.id, value}]})}
  return w.journal.transact(view=>{
    const made=w.ws.recorded(products).change(view, {command:{operation, digest:'d'}})
    return {changes:made.changes}
  })
}
async function reserved(w, a){
  const uploads=createUploads({journal:w.journal, clock:w.clock, workspace, account,
    folder:pathJoin(tmpdir(), 'luma-never-written'), keys:w.keys})
  await uploads.begin(a.channel, {upload:'u1', file:'f1', note:'n1', name:'take.webm', mime:'audio/webm',
    size:null, raw:null, pieces:null, anchor:8, sound:true, block:'blk'})
}

test('a save by the engine moves the anchor of a reserved upload of that note in the same append', async()=>{
  const {w, a}=await pair()
  await reserved(w, a)
  const before=w.store.counts().appends, note=w.note()
  await engineSave(w, 'op_save', {...note, revision:2, operation:'op_save', body:{...note.body, text:'zero\n'+T0}})
  assert.equal(w.store.counts().appends, before+1)
  assert.equal(w.view.row('uploads','u1').anchor, 13)
})

test('a save by the engine that brings a deleted note back moves the anchor from the text before the deletion', async()=>{
  for(const byEngine of [false, true]){
    const {w, a}=await pair()
    await reserved(w, a)
    const note=w.note()
    const gone={...note, revision:2, status:'deleted', body:{text:'', diagrams:[], published:null, files:[]}}
    if(byEngine) await engineSave(w, 'op_gone', {...gone, operation:'op_gone'})
    else await a.send({op:'delete'}, {on:whole(note)})
    const now=w.note()
    await engineSave(w, 'op_back', {...note, revision:now.revision+1, operation:'op_back'})
    assert.equal(w.view.row('uploads','u1').anchor, 8, 'deleted by '+(byEngine ? 'the engine' : 'a device'))
  }
})

const memberWorkspace=w=>{
  let made=0
  return createWorkspace({journal:w.journal, clock:w.clock, newId:()=>'member-'+(++made), workspace, account:member,
    keys:w.keys, head:null, limits:{}, member:true})
}
const local=(ws, of, operation, id, change, on)=>
  ws.submitLocal({account:of, device:'m', operation, kind:'note', id, base:null, change, on})

test('a member changes, through the own workspace, a note that the import gave the member as author', async()=>{
  const w=await world()
  await w.seed('theirs', T0, {account:member, author:{kind:'member', id:member, label:'none'}})
  const answer=await local(memberWorkspace(w), member, 'm1', 'theirs', {op:'edit', fields:{text:'member\n'}}, {text:T0})
  assert.equal(outcome(answer), 'applied')
})

test('typing on after a held publish keeps the published copy', async()=>{
  const {w, a, b}=await pair()
  await a.edit({text:'draft\n', draft:true}, {text:T0, draft:false})
  const published=w.note().body.published
  await b.type('draft\n', 'from B\n')
  const held=await a.send({op:'publish', fields:{text:'mine\n', draft:false}}, {on:{text:'draft\n', draft:true}})
  assert.equal(outcome(held), 'held')
  const more=await a.edit({text:'mine and more\n', draft:true}, {text:'mine\n', draft:false})
  assert.equal(outcome(more), 'held')
  const [open]=w.open()
  assert.equal(open.change.op, 'edit')
  await a.send({op:'resolve', held:open.id, choice:'restore'}, {on:whole(w.note())})
  assert.deepEqual([w.text(), w.note().body.draft, w.note().body.published], ['mine and more\n', true, published])
})

test('a note that comes back from a deletion as a draft keeps the body before the deletion as published', async()=>{
  const {w, a, b}=await pair()
  await b.send({op:'delete'}, {on:whole(w.note())})
  const held=await a.edit({text:'my draft\n', draft:true}, {text:T0, draft:false})
  assert.equal(outcome(held), 'held')
  await a.send({op:'resolve', held:held.held, choice:'restore'}, {on:whole(w.note())})
  const {published, text}=w.note().body
  assert.equal(text, 'my draft\n')
  assert.equal(published.sha, 'sha256:'+hex(T0))
  assert.equal(published.revision, 1)
  assert.equal(JSON.parse(w.view.text(published.held).text).text, T0)
})

test('forget leaves no text of a member behind, also one that no row names any longer', async()=>{
  const w=await world()
  const theirs=memberWorkspace(w)
  const step=(operation, change, on)=>local(theirs, member, operation, 't1', change, on)
  await step('m1', {op:'create', fields:{text:'private words'}}, null)
  await step('m2', {op:'edit', fields:{draft:true}}, {draft:null})
  await step('m3', {op:'publish', fields:{text:'private words', draft:false}}, {text:'private words', draft:true})
  await w.write([{table:'media', id:'m1', value:{...mediaRow('m1', 't1', {speech:{source:'person', engine:null,
    language:null, key:null, state:'ready', segments:[], sha:null, proposal:null}}), account:member}}])
  const heard={file:'m1', engine:'mac', language:'en', state:'ready', segments:[]}
  await theirs.transcribed({...heard, key:'k1', text:'private proposal'})
  await theirs.transcribed({...heard, key:'k2', text:'private proposal two'})
  await w.ws.forget(member)
  assert.deepEqual(w.view.rows('texts').filter(row=>row.text?.includes('private')), [])
})

test("a member's workspace reads and changes the rows of that member alone, and its new note has the author that the import gives", async()=>{
  const {w}=await pair()
  const theirs=memberWorkspace(w)
  await w.seed('mine', T0, {account:member})
  assert.deepEqual(await local(theirs, member, 'm1', 'mine', {op:'edit', fields:{text:'x'}}, {text:T0}),
    {ok:false, code:'not_found'})
  assert.equal(outcome(await local(theirs, member, 'm2', 'new', {op:'create', fields:{text:'member words'}}, null)), 'applied')
  assert.deepEqual(w.note('new').author, {kind:'member', id:member, label:'none'})
  await w.seed('own', T0, {author:{kind:'member', id:account, label:'none'}})
  assert.deepEqual(await local(w.ws, account, 'o1', 'own', {op:'edit', fields:{text:'x'}}, {text:T0}),
    {ok:false, code:'not_found'})
})

test('a first draft edit of a published note and then a delete in one queue deletes and holds nothing', async()=>{
  const {w, a}=await pair()
  const copied=whole(w.note())
  await a.edit({text:'draft\n', draft:true}, {text:T0, draft:false})
  assert.equal(outcome(await a.send({op:'delete'}, {on:{...copied, text:'draft\n', draft:true}})), 'applied')
  assert.deepEqual(w.open(), [])
})

test('a submit whose ID names a row of the other kind is not_found and opens no held row', async()=>{
  const {w, a}=await pair()
  await w.write([{table:'media', id:'m1', value:mediaRow('m1', 'n1')}])
  const gone={ok:false, code:'not_found'}
  assert.deepEqual(await a.edit({name:'x.webm'}, {name:'take.webm'}, {id:'n1', kind:'media'}), gone)
  assert.deepEqual(await a.edit({text:'x'}, {text:''}, {id:'m1'}), gone)
  assert.deepEqual(w.view.rows('held'), [])
})
