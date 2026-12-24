import test from 'node:test'
import assert from 'node:assert/strict'
import * as vault from '../web/workspace-crypto.js'
import {createReplica,join,memoryStore} from '../web/workspace-replica.js'

const account='0b8e6c1a-2f4d-4a7b-9c11-5d2e8f3a6b01'
const workspace='7c1d9e2f-8a3b-4c5d-9e6f-1a2b3c4d5e6f'
const utf8=text=>new TextEncoder().encode(text)

// A small stand-in of submit and feed. It takes on and judges nothing: an edit is applied unless the next answer
// in 'next' says merged or held. The feed is by the items of the answered operations, as the edits rows give it.
async function coordinator(publicKey){
  const key=await vault.newKey()
  const envelope=await vault.wrap({key,keyVersion:1,workspace,recipient:publicKey})
  const notes=new Map(),held=new Map(),receipts=new Map(),log=[]
  const world={line:'first',ancestry:[],n:0,edits:[],messages:[],notes,held,drop:[],next:[],refused:new Map()}
  const note=(id,revision,status,fields)=>{
    const {title='',...body}=fields
    return {kind:'note',id,revision,title,account,workspace,status,body:{text:'',pinned:false,draft:false,...body}}
  }
  world.write=(id,fields,status='known')=>{
    const present=notes.get(id)
    const revision=(present?.revision??0)+1
    const old=present?{title:present.title,...present.body}:{}
    const row=note(id,revision,status,{...old,...(typeof fields==='string'?{text:fields}:fields)})
    if(status==='deleted') row.body={text:'',diagrams:[],published:null,files:[]}
    notes.set(id,row)
    log.push({n:++world.n,item:id})
    return revision
  }
  world.hold=(heldId,{id,base,change,on},closed=null)=>{
    held.set(heldId,{id:heldId,workspace,account,item:id,base,change,on,device:'device-1',at:0,closed})
    log.push({n:++world.n,item:id})
    return heldId
  }
  // A backup that holds what was answered up to 'until' is restored under a new line.
  world.restore=(line,until)=>{
    world.ancestry=[...world.ancestry,{line:world.line,until}]
    world.line=line
  }
  world.touch=id=>{log.push({n:++world.n,item:id})}
  const receipt=message=>{
    const {operation,id,change}=message
    let {outcome='applied',held:named=null,text}=world.next.shift()??{}
    if(change.op==='resolve'){
      held.get(change.held).closed=change.choice
      log.push({n:++world.n,item:id})
    }else if(outcome==='held') named=world.hold(operation,message)
    else{
      if(outcome==='applied') world.edits.push(operation)
      world.write(id,text??change.fields,change.op==='delete'?'deleted':'known')
    }
    return {ok:true,outcome,revision:notes.get(id)?.revision??0,n:world.n,held:named,line:world.line}
  }
  // drop: 'request' or 'reply', one for each call that is to be lost.
  world.submit=async message=>{
    const lost=world.drop.shift()
    if(lost==='request') throw Error('lost')
    world.messages.push(structuredClone(message))
    const code=world.refused.get(message.operation)??world.refused.get('all')
    if(code) return {ok:false,code}
    if(!receipts.has(message.operation)) receipts.set(message.operation,receipt(message))
    if(lost==='reply') throw Error('lost')
    return {...receipts.get(message.operation),line:world.line}
  }
  world.feed=async({cursor,line})=>{
    const snapshot=cursor===0 || line!==world.line
    const items=new Set(snapshot?[...notes.keys(),...[...held.values()].map(row=>row.item)]
      :log.filter(entry=>entry.n>cursor).map(entry=>entry.item))
    const found=[...notes.values()].filter(row=>items.has(row.id)).map(row=>['notes',row])
      .concat([...held.values()].filter(row=>items.has(row.item)).map(row=>['held',row]))
    const rows=[]
    for(const [table,row] of found){
      const revision=row.revision??0
      const box=await vault.seal(key,[account,workspace,table,row.id,revision,1],utf8(JSON.stringify(row)))
      const n=log.findLast(entry=>entry.item===(table==='held'?row.item:row.id))?.n??0
      const of=world.ancestry.find(past=>past.until>=n)?.line??world.line
      rows.push({table,id:row.id,revision,n,line:of,box:Buffer.from(box).toString('base64url')})
    }
    for(const id of items) if(!snapshot && !notes.has(id)) rows.push({table:'notes',id,revision:0,n:world.n,box:null})
    return {ok:true,rows,next:world.n,snapshot,keyVersion:1,envelope,line:world.line,
      ...snapshot && {ancestry:world.ancestry}}
  }
  world.acknowledge=async()=>({ok:true})
  return world
}

async function setup({store=memoryStore({}),online}={}){
  const keys=await vault.deviceKeys({extractable:false})
  const device={id:'device-1',...keys}
  const world=online??await coordinator(device.publicKey)
  let ids=0
  const make=(more={})=>createReplica({store,link:world,device,account,workspace,
    newId:()=>'op-'+(++ids),...more})
  return {store,device,world,make}
}
const create=(id,text)=>({kind:'note',id,change:{op:'create',fields:{text}}})
const change=(id,text)=>({kind:'note',id,change:{op:'edit',fields:{text}}})
const lose=(what,times=3)=>Array(times).fill(what)
const textOf=(replica,id)=>replica.rows().find(row=>row.table==='notes' && row.id===id)?.row.body.text

test('over a small stand-in of submit and feed: a lost request, a lost reply, a crash before and after commit, an order of three edits of one note. One edit each',async()=>{
  const {store,world,make}=await setup()
  let replica=make()
  await replica.open()

  world.drop=['request']
  await replica.edit(create('a','one'))
  assert.equal(replica.state('a'),'saved here')
  await replica.sync()
  assert.equal(replica.state('a'),'on your coordinator')
  assert.equal(world.edits.length,1)

  world.drop=['reply']
  await replica.edit(change('a','two'))
  await replica.sync()
  assert.equal(world.edits.length,2)
  assert.equal(replica.outbox().length,0)

  const commit=store.commit
  store.commit=state=>{const done=commit(state); store.crash(); return done}
  await assert.rejects(replica.edit(change('a','never')))
  store.commit=commit
  replica=make()
  await replica.open()
  assert.equal(textOf(replica,'a'),'two')
  assert.equal(replica.outbox().length,0)

  await replica.edit(change('a','three'))
  store.crash()
  replica=make()
  await replica.open()
  assert.equal(textOf(replica,'a'),'three')
  await replica.sync()
  assert.equal(world.edits.length,3)

  world.messages.length=0
  for(const text of ['four','five','six']) await replica.edit(change('a',text))
  world.drop=['request','reply']
  await replica.sync()
  assert.equal(world.edits.length,6)
  assert.equal(world.held.size,0)
  assert.equal(new Set(world.edits).size,6)
  assert.deepEqual([...new Set(world.messages.map(message=>message.change.fields.text))],['four','five','six'])
  assert.equal(world.notes.get('a').body.text,'six')
  assert.equal(textOf(replica,'a'),'six')
})

test('another account opens nothing of it',async()=>{
  const {store,world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','a private word'))
  await replica.sync()
  await replica.edit(change('a','a second private word'))
  const before=await store.load()
  const other=make({account:'5f3c2b1a-9d8e-4f7a-8b6c-0a1b2c3d4e5f'})
  await assert.rejects(other.open(),/box_refused/)
  await assert.rejects(other.edit(create('b','text')),/box_refused/)
  await assert.rejects(other.sync(),/box_refused/)
  assert.deepEqual(other.rows(),[])
  assert.deepEqual(other.outbox(),[])
  assert.deepEqual(await store.load(),before)
  assert.equal(JSON.stringify(before,(_,value)=>value instanceof Uint8Array?Buffer.from(value).toString('latin1'):value)
    .includes('private word'),false)
  assert.equal(world.edits.length,1)
})

test('another line in the feed: the copy is replaced, a row that only the old copy had goes out as an edit with the old line, and a crash before the commit loses neither',async()=>{
  const {store,world,make}=await setup()
  let replica=make()
  await replica.open()
  await replica.edit(create('kept','same'))
  await replica.edit(create('lost','only on this device'))
  await replica.sync()
  // The coordinator is restored from a backup that has no row 'lost' and has one more.
  world.line='restore_1'
  world.notes.delete('lost')
  world.write('new','from the backup')
  world.messages.length=0

  const commit=store.commit
  store.commit=state=>{const done=commit(state); store.crash(); return done}
  await assert.rejects(replica.sync())
  store.commit=commit
  replica=make()
  await replica.open()
  assert.equal(textOf(replica,'lost'),'only on this device')
  assert.equal(world.messages.length,0)

  world.next=[{outcome:'held'}]
  await replica.sync()
  assert.deepEqual(world.messages.map(({id,line,change,on})=>[id,line,change.op,change.fields.text,on]),
    [['lost','first','edit','only on this device',null]])
  assert.equal(textOf(replica,'new'),'from the backup')
  assert.equal(textOf(replica,'kept'),'same')
  assert.equal(replica.state('lost'),'needs a choice')
  assert.equal([...world.held.values()][0].change.fields.text,'only on this device')
})

test('a held edit asks for a choice until it is answered',async()=>{
  const {world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','one'))
  await replica.sync()
  world.write('a','theirs')
  await replica.edit(change('a','mine'))
  world.next=[{outcome:'held'}]
  assert.deepEqual(await replica.sync(),{sent:1,received:2,held:1})
  assert.equal(replica.state('a'),'needs a choice')
  assert.equal(textOf(replica,'a'),'theirs')
  const [{id}]=replica.rows().filter(row=>row.table==='held')
  await replica.edit({kind:'note',id:'a',change:{op:'resolve',held:id,choice:'discard'}})
  assert.equal(replica.state('a'),'saved here')
})

test('a refusal of not_connected leaves the outbox as it is',async()=>{
  const {world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','one'))
  await replica.edit(create('b','two'))
  const before=replica.outbox()
  world.refused.set('all','not_connected')
  await replica.sync()
  assert.deepEqual(replica.outbox(),before)
  assert.equal(world.messages.length,1)
})

test('two replicas over one store keep the edits of both',async()=>{
  const {make}=await setup()
  const first=make(),second=make()
  await first.open()
  await second.open()
  await Promise.all([first.edit(create('a','one')),second.edit(create('b','two'))])
  const third=make()
  await third.open()
  assert.deepEqual(third.outbox().map(entry=>entry.id).sort(),['a','b'])
})

// A replica that has synced the notes named, each with the text 'one'.
async function synced(...ids){
  const all=await setup()
  const replica=all.make()
  await replica.open()
  for(const id of ids) await replica.edit(create(id,'one'))
  await replica.sync()
  all.world.messages.length=0
  return {...all,replica}
}
const sentOf=world=>world.messages.map(({id,change,on})=>[id,change.fields?.text??change.op,on?.text??null])

test('an entry is the same at every send, whatever the entry before it was answered',async()=>{
  const {replica,world}=await synced('a')
  for(const text of ['two','three','four']) await replica.edit(change('a',text))
  const made=replica.outbox()
  world.next=[{outcome:'applied'},{outcome:'merged',text:'three and theirs'},{outcome:'held'}]
  world.drop=['reply',undefined,'reply','reply','reply']
  await replica.sync()
  await replica.sync()
  assert.equal(replica.outbox().length,0)
  for(const entry of made){
    const sends=world.messages.filter(message=>message.operation===entry.operation)
    assert.ok(sends.length>0)
    for(const message of sends) assert.deepEqual(message,entry)
  }
})

test('the second of two edits made offline has the text of the first in its on',async()=>{
  const {replica}=await synced('a')
  await replica.edit(change('a','two'))
  await replica.edit(change('a','three'))
  assert.deepEqual(replica.outbox().map(entry=>entry.on),[{text:'one'},{text:'two'}])
})

test('an edit with the on of an open editor keeps that on, although the feed changed the row meanwhile',async()=>{
  const {replica,world}=await synced('a')
  const on={text:'one'}
  world.write('a','theirs')
  await replica.sync()
  assert.equal(textOf(replica,'a'),'theirs')
  await replica.edit({...change('a','mine'),on})
  assert.deepEqual(replica.outbox()[0].on,{text:'one'})
  await replica.sync()
  assert.deepEqual(world.messages[0].on,{text:'one'})
})

test('the feed passes over a row with a waiting edit, the copy keeps the text of this device, and the rows behind it arrive',async()=>{
  const {replica,store,world}=await synced('a')
  world.write('a','theirs')
  world.write('b','behind')
  const waiting=await replica.edit(change('a','mine'))
  world.refused.set(waiting.operation,'busy')
  await replica.sync()
  assert.equal(textOf(replica,'a'),'mine')
  assert.equal(textOf(replica,'b'),'behind')
  assert.equal((await store.load()).cursor,world.n)
})

test('the reply is lost, the feed goes past the edit, the repeat finds the receipt: the next feed brings the present row',async()=>{
  const {replica,store,world}=await synced('a')
  const feed=world.feed
  let release,asked
  const inFlight=new Promise(resolve=>asked=resolve),gate=new Promise(resolve=>release=resolve)
  world.feed=async request=>{world.feed=feed; asked(); await gate; return feed(request)}
  const first=replica.sync()
  await inFlight
  await replica.edit(change('a','mine'))
  world.drop=lose('reply')
  await replica.sync()
  world.write('a','theirs later')
  release()
  await first
  assert.equal(replica.outbox().length,1)
  assert.equal(textOf(replica,'a'),'mine')
  await replica.sync()
  assert.equal(replica.outbox().length,0)
  assert.equal(textOf(replica,'a'),'theirs later')
  assert.equal(world.edits.length,2)
  assert.equal((await store.load()).cursor,world.n)
})

test('another line in the feed, a text that the lost host had acknowledged and a pin that waits: both go out',async()=>{
  const {replica,world}=await synced('a')
  await replica.edit(change('a','two'))
  await replica.sync()
  const pin=await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{pinned:true}}})
  world.line='restore_1'
  world.write('a','one')
  world.messages.length=0
  world.refused.set(pin.operation,'busy')
  await replica.sync()
  world.refused.clear()
  world.messages.length=0
  await replica.sync()
  assert.deepEqual(world.messages.map(({line,change,on})=>[line,change,on]),[
    ['first',{op:'edit',fields:{pinned:true}},{pinned:false}],
    ['first',{op:'edit',fields:{text:'two'}},null]
  ])
  assert.equal(replica.outbox().length,0)
})

test('another line in the feed: an open held row that the snapshot lacks goes out again, also where its choice still waits',async()=>{
  const {replica,world}=await synced('a','b','c')
  for(const id of ['a','b','c']) await replica.edit(change(id,'held '+id))
  world.next=[{outcome:'held'},{outcome:'held'},{outcome:'held'}]
  await replica.sync()
  const [a,b,c]=[...world.held.values()]
  // A later edit of c followed its held row.
  world.held.get(c.id).closed='followed'
  world.hold('joined',{id:'c',base:1,change:{op:'edit',fields:{text:'joined c'}},on:{text:'one'}})
  await replica.sync()
  const choice=await replica.edit({kind:'note',id:'b',change:{op:'resolve',held:b.id,choice:'discard'}})
  // The backup has c's first held row, still open, and none of the others.
  world.line='restore_1'
  world.held.delete(a.id)
  world.held.delete(b.id)
  world.held.delete('joined')
  world.held.get(c.id).closed=null
  world.messages.length=0
  world.refused.set(choice.operation,'busy')
  world.next=[{outcome:'held'},{outcome:'held'},{outcome:'held'}]
  await replica.sync()
  assert.equal(world.messages.shift().operation,choice.operation)
  assert.deepEqual(sentOf(world),[['a','held a','one'],['b','held b','one'],['c','joined c','held c']])
  assert.equal(replica.outbox().length,0)
})

test('an entry that is refused holds back the next one for its note and no other',async()=>{
  const {replica,world}=await synced('a','b')
  const first=await replica.edit(change('a','two'))
  await replica.edit(change('a','three'))
  await replica.edit(change('b','other'))
  world.refused.set(first.operation,'invalid_input')
  await replica.sync()
  assert.deepEqual(world.messages.map(message=>message.id),['a','b'])
  assert.deepEqual(replica.outbox().map(entry=>entry.change.fields.text),['two','three'])
})

test('on holds what the change was made on, for each op',async()=>{
  const {replica}=await synced('a')
  const whole={status:'known',title:'',text:'one',pinned:false,draft:false}
  await replica.edit({kind:'note',id:'a',change:{op:'resolve',held:'h',choice:'discard'}})
  await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{title:'T',anchor:'x'}}})
  await replica.edit({kind:'note',id:'a',change:{op:'delete',fields:{}}})
  await replica.edit({kind:'note',id:'a',change:{op:'restore',fields:{}}})
  await replica.edit(create('new','text'))
  assert.deepEqual(replica.outbox().map(entry=>entry.on),[
    whole,{title:'',anchor:null},{...whole,title:'T',anchor:'x'},{status:'deleted'},null])
})

test('a receipt that names a held row puts it into the copy until the feed brings it',async()=>{
  const {replica,world}=await synced('a')
  await replica.edit(change('a','two'))
  world.next=[{outcome:'applied',held:'earlier'}]
  world.feed=async()=>{throw Error('lost')}
  await replica.sync()
  const [row]=replica.rows().filter(found=>found.table==='held')
  assert.deepEqual([row.id,row.row.change.fields.text,row.row.on],['earlier','two',{text:'one'}])
  assert.equal(replica.state('a'),'needs a choice')
})

test('a new device creates a note, the receipt arrives and the feed is lost, the coordinator comes back from a backup without the note: the copy knows its line from the receipt, and the note goes out again',async()=>{
  const {store,world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','only on this device'))
  const feed=world.feed
  world.feed=async()=>{throw Error('lost')}
  await replica.sync()
  assert.equal((await store.load()).line,'first')
  world.feed=feed
  world.line='restore_1'
  world.notes.delete('a')
  world.messages.length=0
  await replica.sync()
  assert.deepEqual(world.messages.map(({id,line,change})=>[id,line,change.fields.text]),
    [['a','first','only on this device']])
})

test('a held row that the copy made from a receipt takes no choice before the feed has brought the coordinator\'s',async()=>{
  const {replica,world}=await synced('a')
  await replica.edit(change('a','two'))
  world.next=[{outcome:'held'}]
  const feed=world.feed
  world.feed=async()=>{throw Error('lost')}
  await replica.sync()
  const [{id}]=replica.rows().filter(row=>row.table==='held')
  const choice={kind:'note',id:'a',change:{op:'resolve',held:id,choice:'discard'}}
  await assert.rejects(replica.edit(choice),/not_found/)
  assert.equal(replica.outbox().length,0)
  world.feed=feed
  await replica.sync()
  await replica.edit(choice)
  assert.equal(replica.outbox().length,1)
})

test('a row with box null drops the item from the copy, unless the outbox has an entry for it',async()=>{
  const {replica,world}=await synced('a','b')
  for(const id of ['a','b']){world.notes.delete(id); world.touch(id)}
  const waiting=await replica.edit(change('b','mine'))
  world.refused.set(waiting.operation,'busy')
  await replica.sync()
  assert.deepEqual(replica.rows().map(row=>row.id),['b'])
  assert.equal(textOf(replica,'b'),'mine')
})

test('another line: a held row whose text an entry in the outbox was made on does not go out a second time',async()=>{
  const {replica,world}=await synced('a')
  await replica.edit(change('a','held a'))
  world.next=[{outcome:'held'}]
  await replica.sync()
  const more=await replica.edit({...change('a','held a, more'),on:{text:'held a'}})
  world.line='restore_1'
  world.held.clear()
  world.messages.length=0
  world.refused.set(more.operation,'busy')
  await replica.sync()
  world.refused.clear()
  world.messages.length=0
  await replica.sync()
  assert.deepEqual(sentOf(world),[['a','held a, more','held a']])
  assert.equal(replica.outbox().length,0)
})

test('a second save in the same typing has the values of the first save as its on',async()=>{
  const {replica,world}=await synced('a')
  const read={text:'one'}
  world.write('a','theirs')
  await replica.sync()
  await replica.edit({...change('a','one more'),on:read})
  world.drop=lose('request')
  await replica.sync()
  await replica.edit({...change('a','one more still'),on:{text:'one more'}})
  await replica.edit(change('a','one more still, again'))
  assert.deepEqual(replica.outbox().map(entry=>entry.on),[{text:'one'},{text:'one more'},{text:'one more still'}])
})

test('a restore of a note whose text the copy does not hold shows no text as its own and takes no edit until the feed has brought the row',async()=>{
  const {replica,world}=await synced('a')
  world.write('a','','deleted')
  await replica.sync()
  await replica.edit({kind:'note',id:'a',change:{op:'restore',fields:{}}})
  assert.equal(textOf(replica,'a'),undefined)
  await assert.rejects(replica.edit(change('a','typed into nothing')),/not_found/)
  await assert.rejects(replica.edit({kind:'note',id:'a',change:{op:'delete',fields:{}}}),/not_found/)
  assert.equal(replica.outbox().length,1)
  world.next=[{outcome:'applied',text:'the text before'}]
  await replica.sync()
  assert.equal(textOf(replica,'a'),'the text before')
  await replica.edit(change('a','typed'))
})

test('a device that is only behind sends nothing after a restore and asks nothing: every row whose seen lies inside the ancestry is known',async()=>{
  const {replica,world}=await synced('a','b')
  world.write('a','newer')
  world.write('b','','deleted')
  world.restore('restore_1',world.n)
  await replica.sync()
  assert.deepEqual(world.messages,[])
  assert.equal(textOf(replica,'a'),'newer')
  assert.equal(textOf(replica,'b'),'')
  assert.equal(replica.state('a'),'on your coordinator')
})

test('a row that the lost host acknowledged after the backup goes out, from the device that typed it and from one that only got it by the feed',async()=>{
  const {replica,world,device}=await synced('a')
  let ids=0
  const other=createReplica({store:memoryStore({}),link:world,device,account,workspace,newId:()=>'other-'+(++ids)})
  await other.open()
  await other.sync()
  const backup=world.n
  await replica.edit(change('a','two'))
  await replica.sync()
  await other.sync()
  assert.equal(textOf(other,'a'),'two')
  world.restore('restore_1',backup)
  for(const one of [replica,other]){
    world.write('a','one')
    world.messages.length=0
    await one.sync()
    assert.deepEqual(world.messages.map(({change,on})=>[change.fields,on]),[[{text:'two'},null]])
  }
})

test('a receipt sets seen of its item to null, so a title that was lost with the host goes out again',async()=>{
  const {replica,world}=await synced('a')
  const backup=world.n
  await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{title:'Plan A'}}})
  const feed=world.feed
  world.feed=async()=>{throw Error('lost')}
  await replica.sync()
  world.feed=feed
  world.restore('restore_1',backup)
  world.write('a',{title:''})
  world.messages.length=0
  await replica.sync()
  assert.deepEqual(world.messages.map(message=>message.change.fields),[{title:'Plan A'}])
})

test('ten notes wait while the coordinator is offline: sync ends at the first entry that gets no answer',async()=>{
  const {world,make}=await setup()
  const replica=make()
  await replica.open()
  for(let i=0;i<10;i++) await replica.edit(create('n'+i,'text'))
  let feeds=0
  const submit=world.submit,feed=world.feed
  world.feed=async request=>{feeds++; return feed(request)}
  let calls=0
  world.submit=async()=>{calls++; throw Error('lost')}
  await replica.sync()
  assert.equal(calls,3)
  world.submit=async message=>{calls++; return submit(message)}
  world.refused.set('all','coordinator_offline')
  await replica.sync()
  assert.equal(calls,4)
  assert.equal(feeds,0)
  assert.equal(replica.outbox().length,10)
})

test('a page of the feed without rows whose next moved on is followed by the next page',async()=>{
  const {replica,world}=await synced('a')
  world.touch('a')
  world.write('b','behind')
  const feed=world.feed
  world.feed=async request=>{
    world.feed=feed
    return {...await feed(request),rows:[],next:request.cursor+1}
  }
  await replica.sync()
  assert.equal(textOf(replica,'b'),'behind')
})

test('an entry that is refused for good is shown as refused, is not sent again, and drop takes it out and brings the coordinator\'s row',async()=>{
  const {replica,store,world}=await synced('a')
  const two=await replica.edit(change('a','two'))
  world.refused.set(two.operation,'invalid_input')
  await replica.sync()
  assert.equal(replica.state('a'),'refused')
  assert.equal(replica.outbox()[0].refused,'invalid_input')
  const three=await replica.edit(change('a','three'))
  await replica.sync()
  assert.equal(world.messages.length,1)
  for(const operation of [three.operation,'unknown']){
    assert.deepEqual(await replica.drop(operation),{ok:false,code:'not_found'})
  }
  assert.deepEqual(await replica.drop(two.operation),{ok:true})
  assert.equal((await store.load()).cursor,0)
  world.refused.set(three.operation,'not_found')
  await replica.sync()
  assert.deepEqual(world.messages[1].on,{text:'two'})
  assert.deepEqual(await replica.drop(three.operation),{ok:true})
  await replica.sync()
  assert.equal(textOf(replica,'a'),'one')
  assert.equal(replica.state('a'),'on your coordinator')
})

test('another line: a held delete goes out again with on null and with the title and the text of its on in fields',async()=>{
  // The held row came by the feed, or the copy made it from a receipt and no feed came since.
  for(const early of [false,true]){
    const {replica,world}=await synced('a')
    await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{title:'Plan A'}}})
    await replica.sync()
    await replica.edit(remove('a'))
    world.next=[{outcome:'held'}]
    const feed=world.feed
    if(early) world.feed=async()=>{throw Error('lost')}
    await replica.sync()
    world.feed=feed
    world.line='restore_1'
    world.held.clear()
    world.messages.length=0
    await replica.sync()
    assert.deepEqual(world.messages.map(({change,on})=>[change,on]),
      [[{op:'delete',fields:{title:'Plan A',text:'one'}},null]])
  }
  // The fields that the held change names itself lie over those of its on, and a null is not named.
  const {replica,world}=await synced('a')
  world.hold('earlier',{id:'a',base:1,change:{op:'delete',fields:{text:'its own'}},on:{title:null,text:'one'}})
  world.touch('a')
  await replica.sync()
  world.line='restore_1'
  world.held.clear()
  world.messages.length=0
  await replica.sync()
  assert.deepEqual(world.messages.map(({change,on})=>[change,on]),[[{op:'delete',fields:{text:'its own'}},null]])
})

test('another line: a deletion that the lost host had taken goes out with the title and the text that the copy still holds, and without them where a tombstone came by the feed',async()=>{
  // tombstone: the feed brought it. backup: what the restored row differs in from the copy.
  for(const [tombstone,backup,fields] of [
    [false,{title:'',text:'zero'},{title:'Plan A',text:'one'}],
    [false,{title:'Plan A',text:'zero'},{text:'one'}],
    [true,{title:'',text:'zero'},{}]
  ]){
    const {replica,world}=await synced('a')
    await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{title:'Plan A'}}})
    await replica.sync()
    const until=world.n
    await replica.edit(remove('a'))
    const feed=world.feed
    if(!tombstone) world.feed=async()=>{throw Error('lost')}
    await replica.sync()
    world.feed=feed
    world.restore('restore_1',until)
    world.write('a',backup)
    world.messages.length=0
    await replica.sync()
    assert.deepEqual(world.messages.map(({change,on})=>[change,on]),[[{op:'delete',fields},null]])
  }
})

test('the plain form of a version is let go when the copy holds it no longer',async t=>{
  const {replica,store}=await synced('a')
  const old=await store.load()
  await replica.edit(change('a','two'))
  await replica.sync()
  await store.commit(old)
  const decrypt=t.mock.method(crypto.subtle,'decrypt')
  await replica.open()
  assert.equal(textOf(replica,'a'),'one')
  assert.ok(decrypt.mock.callCount()>0)
})

const remove=id=>({kind:'note',id,change:{op:'delete',fields:{}}})
const undo=id=>({kind:'note',id,change:{op:'restore',fields:{}}})

test('an undone deletion names the text that the copy still holds, and names nothing where this coordinator has held the row (R1)',async()=>{
  // Another line: the delete waits, so the row keeps what it had of the old line.
  {
    const {replica,world}=await synced('a')
    const backup=world.n
    await replica.edit(change('a','six'))
    await replica.sync()
    world.restore('restore_1',backup)
    world.write('a','one')
    const gone=await replica.edit(remove('a'))
    assert.equal(textOf(replica,'a'),'six')
    world.refused.set(gone.operation,'busy')
    await replica.sync()
    await replica.edit(undo('a'))
    assert.deepEqual(replica.outbox().at(-1).change,{op:'restore',fields:{title:'',text:'six',pinned:false,draft:false}})
    assert.equal(textOf(replica,'a'),'six')
  }
  // The delete was answered and no feed came since: the receipt has set seen to null.
  {
    const {replica,world}=await synced('a')
    await replica.edit(remove('a'))
    world.next=[{outcome:'held'}]
    world.feed=async()=>{throw Error('lost')}
    await replica.sync()
    await replica.edit(undo('a'))
    assert.equal(replica.outbox()[0].change.fields.text,'one')
  }
  // A tombstone that the feed brought: the copy holds the title alone.
  {
    const {replica,world}=await synced('a')
    await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{title:'Plan A'}}})
    await replica.edit(remove('a'))
    await replica.sync()
    await replica.sync()
    world.line='restore_1'
    world.write('a','one')
    world.refused.set('all','busy')
    await replica.sync()
    await replica.edit(undo('a'))
    assert.deepEqual(replica.outbox().at(-1).change,{op:'restore',fields:{title:'Plan A'}})
    assert.equal(textOf(replica,'a'),undefined)
  }
  // This coordinator has held the row.
  {
    const {replica}=await synced('a')
    await replica.edit(remove('a'))
    await replica.edit(undo('a'))
    assert.deepEqual(replica.outbox().at(-1).change,{op:'restore',fields:{}})
    assert.equal(textOf(replica,'a'),'one')
  }
})

test('after a restore of the coordinator an undone deletion goes out again as a restore with on null, also where no field differs, and as an edit where a restore of that note already waits (R5)',async()=>{
  // The undo itself was lost with the host.
  for(const fields of [{text:'one'},{text:'',pinned:undefined,draft:undefined}]){
    const {replica,world}=await synced('a')
    world.write('a',fields)
    await replica.sync()
    await replica.edit(remove('a'))
    await replica.sync()
    const backup=world.n
    await replica.edit(undo('a'))
    await replica.sync()
    // The stand-in's restore gave the row every field again.
    world.write('a',fields)
    await replica.sync()
    world.restore('restore_1',backup)
    world.write('a','','deleted')
    world.messages.length=0
    await replica.sync()
    const differing=fields.text?{text:'one',pinned:false,draft:false}:{}
    assert.deepEqual(world.messages.map(({change,on})=>[change,on]),[[{op:'restore',fields:differing},null]])
  }
  // A restore of the note waits: the fields go as an edit.
  {
    const {replica,world}=await synced('a')
    const gone=await replica.edit(remove('a'))
    await replica.edit(undo('a'))
    world.restore('restore_1',0)
    world.write('a','','deleted')
    world.refused.set(gone.operation,'busy')
    await replica.sync()
    const again=replica.outbox().slice(2)
    assert.deepEqual(again.map(({change,on})=>[change.op,change.fields.text,on]),[['edit','one',null]])
  }
})

test('no resolve is taken while an entry of that item that is no resolve waits in the outbox (R7)',async()=>{
  const {replica,world}=await synced('a','b')
  await replica.edit(change('a','mine'))
  world.next=[{outcome:'held'}]
  await replica.sync()
  const [{id}]=replica.rows().filter(row=>row.table==='held')
  const choice={kind:'note',id:'a',change:{op:'resolve',held:id,choice:'restore'}}
  await replica.edit(change('b','another note'))
  await replica.edit(change('a','more'))
  await assert.rejects(replica.edit(choice),/busy/)
  assert.equal(replica.outbox().length,2)
  await replica.sync()
  await replica.edit(choice)
  await replica.edit(choice)
  assert.equal(replica.outbox().length,2)
})

// One answer of the feed as pages in which every page but the last ends inside a box, in the form of PAGES.
function cutPages({rows,...answer}){
  if(!rows.length) return [{...answer,rows,more:null}]
  const pages=[]
  let page=[]
  for(const row of [...rows].sort((a,b)=>a.table<b.table?-1:a.table>b.table?1:a.id<b.id?-1:1)){
    const half=Math.ceil(row.box.length/2),of=row.box.length
    page.push({...row,slice:{at:0,of},box:row.box.slice(0,half)})
    pages.push({...answer,rows:page,more:{next:answer.next,after:[row.table,row.id],at:half,revision:row.revision}})
    page=[{...row,slice:{at:half,of},box:row.box.slice(half)}]
  }
  return [...pages,{...answer,rows:page,more:null}]
}

// The feed of the stand-in in such pages. A request without more makes the answer anew. spoil may change its pages.
function inPages(world,spoil=pages=>pages){
  const feed=world.feed,asked=[]
  let pages=[],at=0
  world.feed=async request=>{
    asked.push(structuredClone(request))
    if(!request.more){pages=spoil(cutPages(await feed(request))); at=0}
    else at=pages.findIndex(page=>page.more && JSON.stringify(page.more)===JSON.stringify(request.more))+1
    return structuredClone(pages[at])
  }
  return asked
}

test('a feed in pages with a cut after each page: nothing or all of it is in the copy',async()=>{
  const {replica,store,world}=await synced('a','b')
  world.write('a','a of the next feed')
  world.write('b','b of the next feed')
  world.write('c','c of the next feed')
  const before=await store.load(),feed=world.feed
  inPages(world)
  const paged=world.feed
  for(let given=1;given<4;given++){
    let calls=0
    world.feed=async request=>{
      if(request.more && ++calls>=given) throw Error('lost')
      return paged(request)
    }
    await replica.sync()
    assert.deepEqual(await store.load(),before)
    assert.equal(textOf(replica,'a'),'one')
    assert.equal(textOf(replica,'c'),undefined)
  }
  world.feed=paged
  await replica.sync()
  assert.deepEqual(['a','b','c'].map(id=>textOf(replica,id)),
    ['a of the next feed','b of the next feed','c of the next feed'])
  assert.equal((await store.load()).cursor,world.n)
  world.feed=feed
})

test('join of this file: a page that is missing, sent twice or from another revision gives nothing. The comparison with hub/workspace-pages.js is s5d-link\'s',()=>{
  const row=(id,box)=>({table:'notes',id,revision:1,n:1,line:'first',box})
  const rows=[row('a','aaaaaaaa'),row('b','bbbbbbbb'),row('c','cccccccc')]
  const pages=cutPages({ok:true,line:'first',next:9,keyVersion:1,rows})
  const through=sent=>{
    const joiner=join()
    return sent.map(page=>joiner.add(structuredClone(page))).filter(Boolean)
  }
  assert.deepEqual(through(pages),[rows])
  assert.equal(pages.length,4)
  for(let i=0;i<pages.length;i++){
    assert.deepEqual(through(pages.toSpliced(i,1)),[],'without page '+i)
    // A first page sent twice reads as its box begun again at 0, which PAGES allows. A last page sent twice comes
    // after the join has given its rows. Both give the same rows, once.
    assert.deepEqual(through(pages.toSpliced(i,0,pages[i])),i===0 || i===pages.length-1?[rows]:[],'twice page '+i)
  }
  const changed=structuredClone(pages)
  changed[1].rows[0].revision=2
  assert.deepEqual(through(changed),[])
  for(const other of [{line:'second'},{next:10},{keyVersion:2}]){
    assert.deepEqual(through(pages.with(2,{...pages[2],...other})),[])
  }
})

test('a joined box that does not open commits nothing and begins the feed again, once in one sync',async()=>{
  const {replica,store,world}=await synced('a')
  world.write('a','theirs')
  const before=await store.load(),feed=world.feed
  let broken=1
  // The last part of a box is that of another sealing, as after a restart of the coordinator.
  const spoil=pages=>{
    if(broken-->0){
      const last=pages.at(-1).rows[0]
      last.box=[...last.box].reverse().join('')
    }
    return pages
  }
  let asked=inPages(world,spoil)
  await replica.sync()
  assert.equal(textOf(replica,'a'),'theirs')
  assert.deepEqual(asked.filter(request=>!request.more).map(request=>request.cursor).slice(0,2),
    [before.cursor,before.cursor])

  world.write('a','theirs again')
  const held=await store.load()
  world.feed=feed
  broken=Infinity
  asked=inPages(world,spoil)
  await replica.sync()
  assert.equal(asked.filter(request=>!request.more).length,2)
  assert.deepEqual(await store.load(),held)
  broken=0
  await replica.sync()
  assert.equal(textOf(replica,'a'),'theirs again')
})

test('two copies over one database: an edit in each, both in the outbox, none lost',async()=>{
  const {store,make}=await setup()
  // No turn that the two share, as in two tabs without Web Locks.
  const bare={load:store.load,commit:store.commit}
  const first=make({store:bare}),second=make({store:bare})
  await first.open()
  await second.open()
  await Promise.all([first.edit(create('a','one')),second.edit(create('b','two'))])
  const third=make()
  await third.open()
  assert.deepEqual(third.outbox().map(entry=>entry.id).sort(),['a','b'])
  assert.deepEqual(third.rows().map(row=>row.id).sort(),['a','b'])
})

test('one edit in 1,000 notes writes at most three records',async()=>{
  const {store,world,make}=await setup()
  for(let i=0;i<1000;i++) world.write('n'+i,'text '+i)
  const replica=make()
  await replica.open()
  await replica.sync()
  assert.equal(replica.rows().length,1000)
  await replica.edit(change('n500','changed'))
  assert.ok(store.written>0 && store.written<=3,'records written: '+store.written)
  assert.equal(textOf(replica,'n500'),'changed')
})

test('a refused entry holds back its item alone and stands in outbox() with its code. drop as in step 4 takes it alone. With following true it takes what waits behind it too and gives all of them, in one commit with cursor 0',async()=>{
  for(const following of [false,true]){
    const {replica,store,world}=await synced('a','b')
    const first=await replica.edit(change('a','two'))
    await replica.edit(change('a','three'))
    await replica.edit(change('b','other'))
    await replica.edit(change('a','four'))
    world.refused.set(first.operation,'key_reused')
    await replica.sync()
    assert.deepEqual(world.messages.map(message=>message.id),['a','b'])
    assert.equal(replica.outbox()[0].refused,'key_reused')
    assert.equal(replica.state('b'),'on your coordinator')
    await replica.edit(change('b','waits'))
    const waiting=replica.outbox()
    let commits=0
    const commit=store.commit
    store.commit=(...state)=>{commits++; return commit(...state)}
    const answer=await replica.drop(first.operation,{following})
    store.commit=commit
    assert.equal(commits,1)
    assert.equal((await store.load()).cursor,0)
    if(following){
      assert.deepEqual(answer,{ok:true,entries:waiting.filter(entry=>entry.id==='a')})
      assert.deepEqual(replica.outbox().map(entry=>entry.id),['b'])
    }else{
      assert.deepEqual(answer,{ok:true})
      assert.deepEqual(replica.outbox().map(entry=>entry.change.fields.text),['three','four','waits'])
    }
  }
})

test('take puts one row into the copy without cursor or line, and not over a waiting edit or a newer row',async()=>{
  const {replica,store,world}=await synced('a','b')
  const {cursor,line}=await store.load()
  const rowOf=(id,revision,text)=>({...world.notes.get(id),revision,body:{...world.notes.get(id).body,text}})
  await replica.take(rowOf('a',5,'opened'))
  await replica.take({...rowOf('a',1,'new'),id:'c'})
  assert.equal(textOf(replica,'a'),'opened')
  assert.equal(textOf(replica,'c'),'new')
  await replica.take(rowOf('a',4,'older'))
  assert.equal(textOf(replica,'a'),'opened')
  await replica.edit(change('b','mine'))
  await replica.take(rowOf('b',9,'theirs'))
  assert.equal(textOf(replica,'b'),'mine')
  assert.equal(replica.outbox().length,1)
  const after=await store.load()
  assert.deepEqual([after.cursor,after.line],[cursor,line])
})

test('publish, unpublish and an edit that brings draft lie over the row of the copy, and published is null after publish',async()=>{
  const {replica,world}=await synced('a')
  world.write('a',{published:{revision:1}})
  await replica.sync()
  const body=()=>replica.rows()[0].row.body
  await replica.edit({kind:'note',id:'a',change:{op:'edit',fields:{draft:true}}})
  assert.equal(body().draft,true)
  await replica.edit({kind:'note',id:'a',change:{op:'publish',fields:{text:'seen',draft:false}}})
  assert.deepEqual([body().text,body().draft,body().published],['seen',false,null])
  await replica.edit({kind:'note',id:'a',change:{op:'unpublish',fields:{draft:true}}})
  assert.equal(body().draft,true)
  assert.deepEqual(replica.outbox().map(entry=>entry.on),
    [{draft:false},{text:'one',draft:true},{draft:false}])
})

test('a new device ID and key keep the outbox and the rows',async()=>{
  const {replica,store}=await synced('a')
  await replica.edit(change('a','waits'))
  const keys=await vault.deviceKeys({extractable:false})
  const world=await coordinator(keys.publicKey)
  const again=createReplica({store,link:world,device:{id:'device-2',...keys},account,workspace,newId:()=>'new-1'})
  await again.open()
  assert.equal(textOf(again,'a'),'waits')
  assert.deepEqual(again.outbox(),replica.outbox())
  await again.sync()
  assert.deepEqual(world.messages.map(message=>message.change.fields.text),['waits'])
})
