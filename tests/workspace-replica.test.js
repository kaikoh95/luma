import test from 'node:test'
import assert from 'node:assert/strict'
import * as vault from '../web/workspace-crypto.js'
import {createReplica,memoryStore} from '../web/workspace-replica.js'

const account='0b8e6c1a-2f4d-4a7b-9c11-5d2e8f3a6b01'
const workspace='7c1d9e2f-8a3b-4c5d-9e6f-1a2b3c4d5e6f'
const utf8=text=>new TextEncoder().encode(text)

// A small stand-in of submit and feed: receipts by operation, a revision for each note, a sealed feed.
async function coordinator(publicKey){
  const key=await vault.newKey()
  const envelope=await vault.wrap({key,keyVersion:1,workspace,recipient:publicKey})
  const notes=new Map(),held=new Map(),receipts=new Map()
  const world={line:'first',n:0,edits:[],messages:[],notes,held,drop:[],refuse:null}
  const note=(id,revision,text,status='known')=>({kind:'note',id,revision,title:'',account,workspace,status,
    body:{text,pinned:false,draft:false}})
  world.write=(id,text,status)=>{
    const revision=(notes.get(id)?.row.revision??0)+1
    notes.set(id,{n:++world.n,row:note(id,revision,text,status)})
    return revision
  }
  const receipt=({operation,id,base,change,line})=>{
    const present=notes.get(id)?.row
    const answer=(outcome,revision,heldId=null)=>({ok:true,outcome,revision,n:world.n,held:heldId,line:world.line})
    const hold=()=>{
      held.set(operation,{n:++world.n,row:{id:operation,workspace,account,item:id,base,change,device:'d',at:0,closed:null}})
      return answer('held',present?.revision??0,operation)
    }
    const apply=text=>{
      world.edits.push(operation)
      return answer('applied',world.write(id,text,change.op==='delete'?'deleted':'known'))
    }
    if(change.op==='create') return present?hold():apply(change.fields.text)
    const text=change.op==='delete'?'':change.fields.text
    if(present && present.body.text===text && line!==world.line) return answer('already',present.revision)
    if(line!==world.line || !present || present.revision!==base) return hold()
    return apply(text)
  }
  // drop: 'request' or 'reply', one for each call that is to be lost.
  world.submit=async message=>{
    const lost=world.drop.shift()
    if(lost==='request') throw Error('lost')
    world.messages.push(structuredClone(message))
    if(world.refuse) return {ok:false,code:world.refuse}
    if(!receipts.has(message.operation)) receipts.set(message.operation,receipt(message))
    if(lost==='reply') throw Error('lost')
    return receipts.get(message.operation)
  }
  world.feed=async({cursor,line})=>{
    if(world.refuse) return {ok:false,code:world.refuse}
    const snapshot=cursor===0 || line!==world.line
    const rows=[]
    for(const [table,map] of [['notes',notes],['held',held]]){
      for(const [id,{n,row}] of map){
        if(!snapshot && n<=cursor) continue
        const revision=row.revision??0
        const box=await vault.seal(key,[account,workspace,table,id,revision,1],utf8(JSON.stringify(row)))
        rows.push({table,id,revision,n,box:Buffer.from(box).toString('base64url')})
      }
    }
    return {ok:true,rows,next:world.n,snapshot,keyVersion:1,envelope,line:world.line}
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
  assert.equal(world.notes.get('a').row.body.text,'six')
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

  await replica.sync()
  assert.deepEqual(world.messages.map(({id,line,change})=>[id,line,change.op,change.fields.text]),
    [['lost','first','edit','only on this device']])
  assert.equal(textOf(replica,'new'),'from the backup')
  assert.equal(textOf(replica,'kept'),'same')
  assert.equal(textOf(replica,'lost'),undefined)
  assert.equal(replica.state('lost'),'needs a choice')
  assert.equal([...world.held.values()][0].row.change.fields.text,'only on this device')
})

test('a held edit asks for a choice until it is answered',async()=>{
  const {world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','one'))
  await replica.sync()
  world.write('a','theirs')
  await replica.edit(change('a','mine'))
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
  world.refuse='not_connected'
  await replica.sync()
  assert.deepEqual(replica.outbox(),before)
  assert.equal(world.messages.length,1)
})

test('a row with an edit that was not sent is taken from the feed later',async()=>{
  const {world,make}=await setup()
  const replica=make()
  await replica.open()
  await replica.edit(create('a','one'))
  await replica.sync()
  world.write('a','theirs')
  await replica.edit(change('a','mine'))
  world.drop=['request','request','request']
  await replica.sync()
  assert.equal(textOf(replica,'a'),'mine')
  await replica.sync()
  assert.equal(textOf(replica,'a'),'theirs')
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
