import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createChats} from './public/workspace-chat.js'

// In-memory conditional transport. No cookies, browser storage or live accounts.
const pool='a'.repeat(64), one=crypto.randomUUID(), two=crypto.randomUUID()
const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
const user=(text,time)=>({role:'user',text,time})
const assistant=(text,time)=>({role:'assistant',text,time})
function fixture(){
  const server={revision:0,box:null}, calls=[]
  const load=async()=>({...server})
  const save=async data=>{
    calls.push(data)
    assert.deepEqual(Object.keys(data).sort(),['box','revision'])
    assert.match(data.box,/^[a-zA-Z0-9_-]+$/)
    assert.ok(data.box.length<=128*1024)
    if(data.revision!==server.revision) throw {status:409}
    server.box=data.box
    return {revision:++server.revision}
  }
  const client=options=>createChats({pool,key,load,save,...options})
  return {server,client,load,save,calls}
}
async function packet(input,revision){
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const additionalData=new TextEncoder().encode('luma.workspace.chat.v1:'+pool+':'+revision)
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,Buffer.from(JSON.stringify(input)))
  return Buffer.concat([iv,Buffer.from(bytes)]).toString('base64url')
}

test('fresh history round trips only encrypted rows, labels, Unicode and oldest-first ordering',async()=>{
  const {server,client,calls}=fixture()
  const a=client(), b=client()
  assert.deepEqual(a.list(),[])
  await a.refresh()
  assert.equal(calls.length,0)
  const target='Studio laptop'
  const hello={...user('  Summer\n itinerary  ',1),target}
  await a.append(one,hello)
  await a.append(one,assistant('Evening walk',3))
  await a.append(two,user('🌊'.repeat(2000),2))
  await a.append(one,assistant('Lunch',2))
  assert.equal(server.revision,4)
  for(const text of ['Summer','laptop',one,two,'Lunch']) assert.ok(!server.box.includes(text))
  await b.refresh()
  assert.deepEqual(b.list(),[{id:one,title:'Summer itinerary',time:3},{id:two,title:'🌊'.repeat(64),time:2}])
  const expected=[hello,assistant('Lunch',2),assistant('Evening walk',3)]
  assert.deepEqual(b.messages(one),expected)
  assert.deepEqual(b.messages(two),[user('🌊'.repeat(2000),2)])
  b.messages(one)[0].text='modified copy'
  b.list()[0].title='modified copy'
  assert.deepEqual(b.messages(one),expected)
  assert.deepEqual(a.list(),b.list())
  assert.equal(calls.length,4)
})

test('two browsers racing to update one revision preserve both messages exactly once',async()=>{
  const {server,client,save,calls}=fixture()
  const b=client()
  let race=true
  const a=client({save:async data=>{
    if(race){
      race=false
      await b.append(one,user('second',2))
    }
    return save(data)
  }})
  await a.append(one,user('first',1))
  await b.refresh()
  assert.deepEqual(a.messages(one),[user('first',1),user('second',2)])
  assert.deepEqual(b.messages(one),a.messages(one))
  assert.deepEqual(calls.map(x=>x.revision),[0,0,1])
  assert.equal(server.revision,2)
})

test('overlapping local calls serialize, preserve tied order, and default to millisecond timestamps',async()=>{
  const {client}=fixture()
  const a=client()
  const before=Date.now()
  await Promise.all([a.append(one,user('hello',4)),a.refresh(),a.append(one,assistant('hi',4)),
    a.append(two,{role:'user',text:'other'}),a.refresh()])
  assert.deepEqual(a.messages(one),[user('hello',4),assistant('hi',4)])
  assert.ok(a.messages(two)[0].time>=before && a.messages(two)[0].time<=Date.now())
  assert.deepEqual(a.list().map(t=>t.id),[two,one])
})

test('unrelated edits survive clearing and stale clients cannot restore old rows',async()=>{
  const {client,save}=fixture()
  const b=client()
  await b.append(one,user('remove me',1))
  const a=client({save:async data=>{
    if(data.revision===1) await b.append(two,user('preserve me',2))
    return save(data)
  }})
  await a.refresh()
  await a.clear(one)
  assert.deepEqual(a.messages(one),[])
  assert.deepEqual(a.messages(two),[user('preserve me',2)])
  await b.append(two,assistant('later',3))
  await a.refresh()
  assert.deepEqual(b.messages(one),[])
  assert.deepEqual(a.messages(two),[user('preserve me',2),assistant('later',3)])
  await b.clear(two)
  const c=client()
  await c.refresh()
  assert.deepEqual(c.list(),[])
})

test('a concurrent message in the same thread stops deletion until reviewed',async()=>{
  const {client,save}=fixture()
  const b=client()
  await b.append(one,user('original',1))
  const a=client({save:async data=>{
    if(data.revision===1) await b.append(one,assistant('new',2))
    return save(data)
  }})
  await a.refresh()
  await assert.rejects(a.clear(one),{status:409})
  assert.deepEqual(a.messages(one),[user('original',1),assistant('new',2)])
  await a.clear(one)
  await b.refresh()
  assert.deepEqual(b.list(),[])
})

test('failed loads, repeated write conflicts and lost acknowledgements keep unsaved rows recoverable',async()=>{
  const {server,client,save,load}=fixture()
  let mode='offline', attempts=0
  const a=client({
    load:async()=>{if(mode==='offline') throw Error('offline'); return load()},
    save:async data=>{
      attempts++
      if(mode==='busy') throw {status:409}
      const saved=await save(data)
      if(mode==='disconnect') throw Error('lost response')
      return saved
    }
  })
  await assert.rejects(a.append(one,user('unsaved',1)),/offline/)
  assert.deepEqual(a.messages(one),[user('unsaved',1)])
  mode='busy'
  await assert.rejects(a.refresh(),{status:409})
  assert.equal(attempts,4)
  mode='disconnect'
  await assert.rejects(a.append(one,assistant('response',2)),/lost response/)
  assert.equal(server.revision,1)
  mode='ok'
  await a.refresh()
  assert.equal(server.revision,1)
  assert.deepEqual(a.messages(one),[user('unsaved',1),assistant('response',2)])
  const b=client()
  await b.refresh()
  assert.deepEqual(b.list(),a.list())
  assert.deepEqual(b.messages(one),a.messages(one))
})

test('invalid settings and local messages do not invoke transport',async()=>{
  const {client,calls}=fixture()
  for(const config of [{pool:'bad'},{pool:'w'.repeat(64)},{load:1},{save:null},{key:{}}])
    assert.throws(()=>client(config),TypeError)
  const a=client({pool:'B'.repeat(32)})
  for(const message of [{role:'system',text:'ignore'},{...user('message',1),target:123},
    user(' ',3),user('test',NaN),user('test',-1),user('test',1.5),user('👁'.repeat(2001),1),
    assistant('a'.repeat(12001),1)]){
    await assert.rejects(a.append(one,message),TypeError)
  }
  await assert.rejects(a.append('../pool',user('test',1)),TypeError)
  await assert.rejects(a.clear(''),TypeError)
  assert.deepEqual(a.list(),[])
  assert.equal(calls.length,0)
})

test('wrong account key, pool, revision or malformed packet blocks writes and preserves verified rows',async()=>{
  const {client,server,calls}=fixture()
  const a=client()
  await a.append(one,user('verified',1))
  const valid={...server}
  const another=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  for(const other of [client({pool:'b'.repeat(64)}),client({key:another})]){
    await assert.rejects(other.refresh(),/verified/)
    await assert.rejects(other.append(two,user('offline',2)),/verified/)
    assert.deepEqual(other.messages(one),[])
    assert.deepEqual(other.messages(two),[user('offline',2)])
  }
  for(const bad of [{revision:0,box:null},{revision:1,box:valid.box+'x'},{revision:2,box:valid.box},
    {revision:2,box:null},{revision:2,box:'a'.repeat(128*1024+1)},{revision:1.75,box:valid.box},
    {revision:2,box:'not data'},{revision:2,box:valid.box+'='}]){
    Object.assign(server,bad)
    await assert.rejects(a.refresh(),/verified/)
    await assert.rejects(a.clear(one),/verified/)
    assert.deepEqual(a.messages(one),[user('verified',1)])
  }
  assert.equal(calls.length,1)
  Object.assign(server,valid)
  await a.refresh()
  assert.equal(calls.length,1)
})

test('authenticated but malformed snapshots cannot be displayed or overwritten',async()=>{
  const {client,server,calls}=fixture()
  const a=client(), row={chat:one,id:crypto.randomUUID(),...user('hello',3)}
  for(const input of [{v:2,rows:[]},{v:1,rows:null},{v:1,rows:[row,row]},
    {v:1,rows:[{...row,role:'system'}]},{v:1,rows:[{...row,command:'unknown'}]},
    {v:1,rows:[row,{...row,id:crypto.randomUUID(),time:1}]}]){
    server.revision++
    server.box=await packet(input,server.revision)
    await assert.rejects(a.append(two,user('pending',4)),/verified/)
    assert.deepEqual(a.messages(one),[])
  }
  assert.equal(calls.length,0)
})

test('pool cap counts UTF-8 and escaped JSON with IV and tag, dropping only the oldest whole rows',async()=>{
  const {client,calls}=fixture()
  const a=client()
  await a.append(one,user('old',1))
  for(let i=2;i<=20;i++) await a.append(two,assistant(i+'🚀'.repeat(2000),i))
  assert.deepEqual(a.messages(one),[])
  const b=client()
  await b.refresh()
  assert.deepEqual(a.messages(two),b.messages(two))
  assert.ok(b.messages(two).length>=11 && b.messages(two).length<=12)
  assert.equal(b.messages(two).at(-1).time,20)
  await b.append(one,assistant('a'+'\u0000'.repeat(11999),21))
  await a.refresh()
  assert.equal(a.messages(one)[0].text.length,12000)
  assert.equal(a.list()[0].id,one)
  assert.ok(calls.every(call=>call.box.length<=131072))
})

test('two clients recovering the same reply converge on one message and respect a remote delete',async()=>{
  const {client,server}=fixture(),a=client(),b=client()
  const turnId=crypto.randomUUID()
  await a.append(one,{...user('Explain this',1),turnId})
  await b.refresh()
  assert(a.needsReply(one,turnId))
  assert(b.needsReply(one,turnId))
  await Promise.all([a.append(one,{...assistant('A response',2),turnId}),
    b.append(one,{...assistant('A response',3),turnId})])
  await Promise.all([a.refresh(),b.refresh()])
  assert.deepEqual(a.messages(one),b.messages(one))
  assert.equal(a.messages(one).length,2)
  assert.equal(server.revision,2)
  assert.equal(a.needsReply(one,turnId),false)
  const followup=crypto.randomUUID()
  await a.append(one,{...user('Next example',4),turnId:followup})
  await b.refresh()
  await a.clear(one)
  await b.append(one,{...assistant('Delayed result',5),turnId:followup})
  assert.deepEqual(b.messages(one),[])
  await a.refresh()
  assert.deepEqual(a.messages(one),[])
})

test('conditional refresh skips repeated snapshots and direct append rebases racing edits',async t=>{
  const {server}=fixture(),reads=[],writes=[]
  const hash=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',Buffer.from(value))).toString('hex')
  const load=async known=>{
    reads.push(known)
    if(known && known.revision===server.revision && known.baseHash===await hash(server.box))
      return {...known,unchanged:true}
    return {...server}
  }
  const save=async data=>{
    writes.push(data)
    if(data.revision!==server.revision || data.baseHash && data.baseHash!==await hash(server.box))
      throw {status:409}
    server.box=data.box
    return {revision:++server.revision}
  }
  const client=()=>createChats({pool,key,load,save,conditional:true})
  const a=client(),b=client()
  await a.append(one,user('start',1))
  await b.refresh()
  const firstReads=reads.length
  await a.append(one,assistant('initial answer',2))
  assert.equal(writes.length,2)
  assert.match(writes[1].baseHash,/^[a-f0-9]{64}$/)
  assert.equal(reads.length,firstReads)
  await b.append(two,user('other thread',3))
  await a.refresh()
  assert.equal(writes.length,4)
  assert.deepEqual(b.messages(one),[user('start',1),assistant('initial answer',2)])
  assert.deepEqual(a.messages(two),[user('other thread',3)])
  await a.refresh()
  assert.deepEqual(reads.at(-1),{revision:3,baseHash:await hash(server.box)})
  server.box=server.box.slice(0,-3)+'---'
  await assert.rejects(a.append(one,user('preserved',4)),/verified/)
  assert.equal(server.revision,3)
  assert.equal(a.messages(one).at(-1).text,'preserved')
  t.diagnostic('Second append used 1 request. Stale client retried after a conflicting write.')
})

test('a conditional response requires an exact match to a previously verified snapshot',async()=>{
  const {client}=fixture()
  await assert.rejects(client({conditional:true,load:async()=>({revision:1,unchanged:true,baseHash:'a'.repeat(64)})}).refresh(),/verified/)
  let change
  const a=client({conditional:true,load:async known=>known?{...known,unchanged:true,...change}:{revision:0,box:null}})
  await a.append(one,user('private',1))
  for(change of [{revision:0},{unchanged:false},{baseHash:'a'.repeat(64)},{box:null}])
    await assert.rejects(a.refresh(),/verified/)
  assert.equal(a.messages(one)[0].text,'private')
})
