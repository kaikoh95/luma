import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createChats} from './public/workspace-chat.js'
import {mergeLinkedTurns,screenTaskTurn} from '../web/chat-history.js'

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

test('one encrypted screen task survives a concurrent follow-up without leaking views or resurrecting deletion',async()=>{
  const {server,client}=fixture(),a=client(),b=client()
  const input={chatId:one,taskId:crypto.randomUUID(),target:'mac',text:'Show this week',stage:'running',
    steps:0,application:'Calendar',detail:'Secret screen contents',image:'pixels'}
  const save=change=>a.screenTask(screenTaskTurn({...input,...change}))
  await save()
  await save()
  assert.equal(server.revision,1)
  assert.equal(a.list()[0].id,one)
  assert.equal(a.list()[0].title,input.text)
  assert.ok(a.hasReceipt(one,input.taskId))
  assert.doesNotMatch(server.box,/Calendar|Show this week|Secret|pixels/)
  await b.refresh()
  assert.deepEqual(b.messages(one).map(m=>m.text),[input.text,'Calendar · In progress · 0 steps'])
  const turnId=crypto.randomUUID()
  await b.append(one,{role:'user',turnId,text:'What happens next?'})
  await save({stage:'waiting',steps:1})
  await b.append(one,{role:'assistant',turnId,text:'Review the calendar.'})
  await save({stage:'complete',steps:2})
  await b.refresh()
  assert.deepEqual(b.messages(one).map(m=>m.text),[input.text,'Calendar · Complete · 2 steps','What happens next?','Review the calendar.'])
  assert.ok(b.atTurn(one,turnId,true))
  await assert.rejects(save({taskId:crypto.randomUUID()}),{status:409})
  await assert.rejects(save({text:'Another prompt'}),{status:409})
  await assert.rejects(save({chatId:two}),{status:409})
  await assert.rejects(save({taskId:turnId,text:'What happens next?'}),{status:409})
  await b.clear(one)
  await assert.rejects(save({stage:'stopped'}),{status:409})
  await a.refresh()
  assert.deepEqual(a.list(),[])
})

test('desktop receipts join an encrypted chat only at its exact committed local turn',async()=>{
  const {server,client}=fixture(),a=client(),b=client()
  const previousTurnId=crypto.randomUUID(),taskId=crypto.randomUUID(),next=crypto.randomUUID()
  const input={chatId:one,previousTurnId,taskId,target:'mac',text:'Show week view',stage:'running'}
  const record=change=>a.screenTask(screenTaskTurn({...input,...change}))
  await assert.rejects(record(),{status:409})
  await b.append(one,{...user('Existing conversation',1),turnId:previousTurnId})
  await assert.rejects(record(),{status:409})
  await b.append(one,{...assistant('Ready',2),turnId:previousTurnId})
  await assert.rejects(record({previousTurnId:crypto.randomUUID()}),{status:409})
  await record()
  assert.equal(a.list().length,1)
  assert.equal(a.list()[0].title,'Existing conversation')
  assert(a.atTurn(one,taskId,true))
  await b.append(one,{...user('Follow-up',Date.now()+100),turnId:next})
  await assert.rejects(record({taskId:crypto.randomUUID()}),{status:409})
  await record({stage:'complete'})
  await b.refresh()
  assert.deepEqual(b.messages(one).map(m=>m.text),['Existing conversation','Ready','Show week view','Screen task · Complete','Follow-up'])
  assert.doesNotMatch(server.box,/Show week view|Existing conversation/)
  await b.clear(one)
  await assert.rejects(record({stage:'waiting'}),{status:409})
  await assert.rejects(record({taskId:crypto.randomUUID()}),{status:409})
})

test('retained execution details attach to earlier replies without changing encrypted v1 rows',async()=>{
  const {client,server}=fixture(),a=client(),b=client()
  const first=crypto.randomUUID(),second=crypto.randomUUID()
  const execution={model:'test/model-v1',effort:'high',permission:'read-only',reported:{model:true}}
  await a.append(one,{...user('Task',1),turnId:first})
  await a.append(one,{...assistant('Done',2),turnId:first,execution})
  const box=Buffer.from(server.box,'base64url')
  const additionalData=new TextEncoder().encode('luma.workspace.chat.v1:'+pool+':'+server.revision)
  const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:box.subarray(0,12),additionalData},key,box.subarray(12))
  const data=JSON.parse(new TextDecoder().decode(raw))
  assert.equal(data.v,1)
  assert.deepEqual(Object.keys(data.rows[1]).sort(),['chat','id','role','text','time'])
  await b.refresh()
  const session={chatId:one,turnId:second,previousExecutions:[{turnId:first,execution}]}
  const original=[user('Task',1),assistant('Done',2)]
  assert.deepEqual(b.messages(one),original)
  assert.deepEqual(b.messages(one,{...session,chatId:two}),original)
  assert.deepEqual(b.messages(one,{...session,turnId:first}),[user('Task',1),{...assistant('Done',2),activityTurn:first}])
  assert.deepEqual(b.messages(one,session),[user('Task',1),{...assistant('Done',2),execution}])
  assert.deepEqual(b.messages(one),original)
})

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
  await a.append(two,user('🌊'.repeat(4000),2))
  await a.append(one,assistant('Lunch',2))
  assert.equal(server.revision,4)
  for(const text of ['Summer','laptop',one,two,'Lunch']) assert.ok(!server.box.includes(text))
  await b.refresh()
  assert.deepEqual(b.list(),[{id:one,title:'Summer itinerary',time:3},{id:two,title:'🌊'.repeat(64),time:2}])
  const expected=[hello,assistant('Lunch',2),assistant('Evening walk',3)]
  assert.deepEqual(b.messages(one),expected)
  assert.deepEqual(b.messages(two),[user('🌊'.repeat(4000),2)])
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
    user(' ',3),user('test',NaN),user('test',-1),user('test',1.5),user(String.fromCharCode(0xd800),1),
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

test('another tab can recover a reply before it has loaded the prompt, even with an earlier local clock',async()=>{
  const {client,server}=fixture(),a=client(),b=client()
  const turnId=crypto.randomUUID()
  await b.refresh()
  await a.append(one,{...user('Question',20),turnId})
  await b.append(one,{...assistant('Answer',10),turnId})
  assert.equal(server.revision,2)
  await a.refresh()
  assert.deepEqual(a.messages(one),[user('Question',20),assistant('Answer',20)])
  assert.deepEqual(a.messages(one),b.messages(one))
  assert.equal(a.needsReply(one,turnId),false)
  const late=client()
  await late.append(one,{...assistant('Second copy',23),turnId})
  assert.deepEqual(late.messages(one),a.messages(one))
  assert.equal(server.revision,2)
})

test('racing copies of one user turn ignore clock differences and yield one recoverable reply',async()=>{
  const {client,save,server}=fixture(),b=client()
  const turnId=crypto.randomUUID()
  const a=client({save:async data=>{
    if(data.revision===0) await b.append(one,{...user('Question',30),turnId})
    return save(data)
  }})
  await a.append(one,{...user('Question',10),turnId})
  assert.equal(server.revision,1)
  assert.deepEqual(a.messages(one),[user('Question',30)])
  await Promise.all([a.append(one,{...assistant('Answer',20),turnId}),
    b.append(one,{...assistant('Answer',40),turnId})])
  await Promise.all([a.refresh(),b.refresh()])
  assert.deepEqual(a.messages(one),b.messages(one))
  assert.deepEqual(a.messages(one).map(row=>row.text),['Question','Answer'])
  assert.ok(a.messages(one)[1].time>=30)
  assert.equal(server.revision,2)
})

test('a conflicting turn ID is rejected without poisoning other local edits or subsequent refreshes',async()=>{
  const {client,save,load}=fixture(),a=client()
  const turnId=crypto.randomUUID()
  const prompt={...user('Original',2),turnId}
  await a.append(one,prompt)
  await assert.rejects(a.append(one,{...user('Different text',3),turnId}),{status:409})
  await assert.rejects(a.append(two,prompt),{status:409})
  let online=false
  const b=client({save,load:async()=>{
    if(!online) throw Error('offline')
    return load()
  }})
  await assert.rejects(b.append(two,user('Keep this',4)),/offline/)
  await assert.rejects(b.append(one,{...user('Different text',5),turnId}),/offline/)
  online=true
  await assert.rejects(b.refresh(),{status:409})
  await b.refresh()
  await a.refresh()
  assert.deepEqual(b.messages(two),[user('Keep this',4)])
  assert.deepEqual(a.messages(two),b.messages(two))
  assert.deepEqual(a.messages(one),[user('Original',2)])
})

test('deletion queued behind a slow refresh cannot erase another browser’s unseen reply',async()=>{
  const {client,load}=fixture()
  let held
  const a=client({load:async()=>{
    if(held) await held.promise
    return load()
  }}),b=client()
  await a.append(one,user('Original',1))
  held=Promise.withResolvers()
  const loading=a.refresh()
  await b.append(one,assistant('Arrived during refresh',2))
  const deleting=a.clear(one)
  held.resolve()
  await loading
  await assert.rejects(deleting,{status:409})
  assert.deepEqual(a.messages(one),b.messages(one))
  await a.clear(one)
  await b.refresh()
  assert.deepEqual(b.messages(one),[])
})

test('an old-browser response cannot revive a chat deleted by another tab',async()=>{
  const {client}=fixture(),a=client(),b=client()
  await a.append(one,user('Old prompt',1))
  await b.refresh()
  await b.clear(one)
  await a.append(one,assistant('Late legacy reply',2))
  await b.refresh()
  assert.deepEqual(a.messages(one),[])
  assert.deepEqual(b.messages(one),[])
  await a.append(two,assistant('Independent notification',3))
  assert.deepEqual(a.messages(two),[assistant('Independent notification',3)])
})

test('clear checks fresh history before coordinator cleanup and runs cleanup only once across retries',async()=>{
  const {client,save,load}=fixture(),b=client()
  await b.append(one,user('original',1))
  let pulls=0,cleanup=0,writes=0
  const a=client({
    load:async()=>{pulls++;return load()},
    save:async data=>{
      assert.equal(cleanup,1)
      writes++
      return save(data)
    }
  })
  await a.refresh()
  await b.append(one,assistant('unseen',2))
  await assert.rejects(a.clear(one,()=>{cleanup++}),{status:409})
  assert.equal(cleanup,0)
  await a.clear(one,async()=>{
    cleanup++
    assert.equal(pulls,3)
    await b.append(two,user('keep',3))
  })
  assert.equal(cleanup,1)
  assert.equal(writes,2)
  assert.deepEqual(a.messages(one),[])
  assert.deepEqual(a.messages(two),[user('keep',3)])
})

test('failed cleanup or another same-chat edit during cleanup prevents deletion',async()=>{
  const {client,server}=fixture(),a=client(),b=client()
  await a.append(one,user('Keep the original',1))
  await assert.rejects(a.clear(one,async()=>{throw Error('Still working')}),/Still working/)
  assert.equal(server.revision,1)
  assert.equal(a.messages(one).length,1)
  let cleanup=0
  await assert.rejects(a.clear(one,async()=>{
    cleanup++
    await b.append(one,assistant('Keep the new reply',2))
  }),{status:409})
  assert.equal(cleanup,1)
  assert.deepEqual(a.messages(one),b.messages(one))
  assert.equal(server.revision,2)
})

test('retrying a pending turn after a disconnection synchronizes it exactly once',async()=>{
  for(const committed of [false,true]){
    const {client,save,server}=fixture(),b=client()
    let disconnected=true
    const a=client({save:async data=>{
      if(!disconnected) return save(data)
      disconnected=false
      if(committed) await save(data)
      throw Error('Disconnected')
    }})
    const turnId=crypto.randomUUID()
    await assert.rejects(a.append(one,{...user('Retry this',1),turnId}),/Disconnected/)
    await a.append(one,{...user('Retry this',2),turnId})
    await b.refresh()
    assert.equal(server.revision,1)
    assert.deepEqual(b.messages(one),[user('Retry this',1)])
    assert.deepEqual(a.messages(one),b.messages(one))
  }
})

test('a replacement for an unsaved answer must be reviewed before cleanup, even with the same turn ID',async()=>{
  const {client,server}=fixture(),b=client()
  const turnId=crypto.randomUUID()
  await b.append(one,{...user('Question',1),turnId})
  const a=client({save:async()=>{throw Error('offline')}})
  await a.refresh()
  await assert.rejects(a.append(one,{...assistant('Waiting for review',2),turnId}),/offline/)
  await b.append(one,{...assistant('Completed',3),turnId})
  let cleanup=0
  await assert.rejects(a.clear(one,()=>{cleanup++}),{status:409})
  assert.equal(cleanup,0)
  assert.deepEqual(a.messages(one),b.messages(one))
  assert.equal(server.revision,2)
})

test('a chat existing only as a pending local edit can still be cleared after cleanup',async()=>{
  const {client,server}=fixture()
  const a=client({save:async()=>{throw Error('offline')}})
  await assert.rejects(a.append(one,user('Unsent',1)),/offline/)
  let cleanup=0
  await a.clear(one,()=>{cleanup++})
  assert.equal(cleanup,1)
  await a.refresh()
  assert.deepEqual(a.list(),[])
  assert.equal(server.revision,0)
})

test('linked messages interleave at verified turn boundaries without acquiring receipts or entering encrypted snapshots',async()=>{
  const {client,server}=fixture()
  const a=client(), b=client()
  const first=crypto.randomUUID(),last=crypto.randomUUID()
  const computer=(text,extra)=>({chatId:one,turnId:crypto.randomUUID(),text,reply:text+' reply',state:'complete',
    target:'mac',luma:true,updatedAt:new Date(50).toISOString(),...extra})
  const opening=computer('Desktop opening',{after:first})
  const middle=computer('Desktop middle',{before:first,after:last})
  const closing=computer('Desktop closing',{before:last,agent:{execution:{model:'from-desktop'}}})
  const copy=computer('Duplicate',{turnId:first})
  const values=()=>a.messages(one).map(m=>m.text)
  const send=async(text,turnId,time)=>{
    await a.append(one,{...user(text,time),turnId})
    await a.append(one,{...assistant(text+' reply',time+1),turnId})
  }
  await a.refresh()
  a.linked([opening],mergeLinkedTurns)
  assert.deepEqual(values(),[opening.text,opening.reply])
  assert.equal(a.hasLocal(one),false)
  assert(!a.needsReply(one,opening.turnId) && !a.atTurn(one,opening.turnId,true) && !a.hasReceipt(one,opening.turnId))
  assert.equal(a.linkedTurn(one).turnId,opening.turnId)
  assert.equal(server.revision,0)
  await send('Web first',first,1)
  await send('Web last',last,3)
  a.linked([copy,middle,opening],mergeLinkedTurns)
  const both=[opening.text,opening.reply,'Web first','Web first reply',middle.text,middle.reply,'Web last','Web last reply']
  assert.deepEqual(values(),both)
  assert.equal(a.linkedTurn(one),undefined)
  assert(a.atTurn(one,last,true))
  a.linked([closing,copy,middle,opening],mergeLinkedTurns)
  assert.deepEqual(values(),[...both,closing.text,closing.reply])
  const shown=a.messages(one,{chatId:one,turnId:last,agent:{execution:{model:'from-web'}}})
  assert.deepEqual(shown.filter(m=>m.execution).map(m=>m.execution.model),['from-web','from-desktop'])
  assert(!a.atTurn(one,last,true) && !a.latestReceipts().has(one))
  assert.equal(a.linkedTurn(one).turnId,closing.turnId)
  assert.equal(a.list().length,1)
  assert.equal(a.list()[0].title,opening.text)
  await b.refresh()
  assert.deepEqual(b.messages(one).map(m=>m.text),['Web first','Web first reply','Web last','Web last reply'])
  await b.clear(one)
  await a.refresh()
  assert.deepEqual(values(),[opening.text,opening.reply,middle.text,middle.reply,closing.text,closing.reply])
  assert.equal(a.hasLocal(one),false)
  await a.append(two,user('Unrelated',30))
  await b.refresh()
  assert.deepEqual(b.messages(one),[])
  a.linked([],mergeLinkedTurns)
  assert.deepEqual(values(),[])
})

test('a queued follow-up accepts only the exact completed linked reply and waits for pending writes',async()=>{
  const {client}=fixture(),writing=Promise.withResolvers(),sent=Promise.withResolvers()
  const a=client({save:async()=>{writing.resolve();return sent.promise}})
  const turnId=crypto.randomUUID(),requestedTarget=crypto.randomUUID(),before=crypto.randomUUID()
  const head={chatId:one,turnId,requestedTarget,before,text:'Question',reply:'Answer',target:'mac',state:'complete',
    agent:{steps:[{title:'Read text',state:'done'}],usage:{calls:2}},updatedAt:new Date().toISOString()}
  await a.refresh()
  for(const change of [{state:'running'},{state:'stopped'},{state:'failed'},{reply:''},{reply:'  '}]){
    a.linked([{...head,...change}],mergeLinkedTurns)
    assert(!a.hasLinkedReceipt(one,turnId))
  }
  a.linked([head],mergeLinkedTurns)
  assert.equal(a.linkedTurn(one).requestedTarget,requestedTarget)
  assert.deepEqual(a.linkedTurn(one).agent,head.agent)
  assert(a.hasLinkedReceipt(one,turnId))
  assert(!a.hasReceipt(one,turnId) && !a.hasLinkedReceipt(one,before) && !a.hasLinkedReceipt(two,turnId))
  const append=a.append(one,{...user('Earlier local turn',1),turnId:before})
  await writing.promise
  assert.equal(a.linkedTurn(one).turnId,turnId)
  assert(!a.hasLinkedReceipt(one,turnId))
  sent.resolve({revision:1})
  await append
  assert(a.hasLinkedReceipt(one,turnId))
  a.linked([],mergeLinkedTurns)
  assert(!a.hasLinkedReceipt(one,turnId))
})
