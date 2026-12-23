// Contract 5.2, createClient and reduce. Every value is written in as plain data from the contracts.
import {test} from 'node:test'
import assert from 'node:assert/strict'

const load=()=>import('../web/engine-client.js')

// A clock that moves only as far as somebody sleeps, so a test of two minutes takes none.
function runningClock(){
  let now=0
  const slept=[]
  return {slept,now:()=>now,sleep:ms=>new Promise(resolve=>{slept.push(ms);setImmediate(()=>{now+=ms;resolve()})})}
}
function fakeDocument(){
  const listeners=new Set()
  return {
    hidden:false,listeners,
    addEventListener:(type,f)=>type==='visibilitychange' && listeners.add(f),
    removeEventListener:(type,f)=>listeners.delete(f),
    show(hidden){this.hidden=hidden;for(const f of [...listeners]) f()}
  }
}
const turns=async(n=20)=>{for(let i=0;i<n;i++) await new Promise(setImmediate)}
const failure=(status,code)=>Object.assign(new Error('x'),status===undefined?{}:{status,code})
const event=(seq,type,value)=>({kind:'event',at:seq,source:null,value:{seq,type,step:null,value}})
const run=(state,data=[],cursor='c',problem=null)=>({result:{v:1,state,problem,ids:{operation:'op_1',cursor},data}})

function recorder(script){
  const calls=[]
  const send=async(entry,input,options)=>{
    calls.push({entry,input:structuredClone(input),long:options.long,signal:options.signal})
    const next=script(calls.length,calls.at(-1))
    if(next instanceof Error) throw next
    return next
  }
  return {calls,send}
}

test('a lost reply, a 503 and a 429 each end in one key on every try. 403, 409 and 413 are sent once. long is true for luma.ask and for a call that says so, and never stands in the body',async()=>{
  const {createClient}=await load()
  let keys=0
  const uuid=()=>'key-'+(++keys)
  for(const status of [undefined,503,429]){
    const {calls,send}=recorder(n=>n<3?failure(status):run('done'))
    const client=createClient({send,surface:'app',clock:runningClock(),uuid})
    const sent=client.ask({action:'luma.ask',input:{text:'hi'},chat:'chat_1'})
    assert.equal((await sent.result).state,'done')
    assert.equal(calls.length,3)
    for(const call of calls){
      assert.equal(call.entry,'start')
      assert.deepEqual(call.input,{action:'luma.ask',input:{text:'hi',chat:'chat_1'},key:sent.key})
      assert.equal(call.long,true)
    }
    await sent.again()
    assert.equal(calls.at(-1).input.key,sent.key)
    const next=client.ask({action:'luma.ask',input:{text:'hi'},chat:'chat_1'})
    await next.result
    assert.notEqual(next.key,sent.key)
  }
  for(const status of [400,401,403,404,409,413]){
    const {calls,send}=recorder(()=>failure(status,'code_'+status))
    const client=createClient({send,surface:'app',clock:runningClock(),uuid})
    await assert.rejects(client.ask({action:'luma.ask',input:{}}).result,{status,code:'code_'+status})
    assert.equal(calls.length,1)
  }
  const {calls,send}=recorder((n,{entry})=>entry==='references.search'?{value:{items:[]}}:run('done'))
  const client=createClient({send,surface:'app',clock:runningClock(),uuid})
  assert.deepEqual(await client.call('references.search',{query:'a'},{long:true}),{items:[]})
  await client.call('references.search',{query:'a'})
  await client.call('start',{action:'notes.save',input:{},key:'k'},{long:true})
  await client.call('start',{action:'luma.ask',input:{},key:'k'})
  assert.deepEqual(calls.map(c=>c.long),[true,false,false,true])
  assert.ok(calls.every(c=>!('long' in c.input)))
})

test('an unanswered send gives up after two minutes with unreachable, and again keeps the key',async()=>{
  const {createClient}=await load()
  let lost=true
  const {calls,send}=recorder(()=>lost?failure():run('done'))
  const clock=runningClock()
  const client=createClient({send,surface:'app',clock,uuid:()=>'k1'})
  const sent=client.ask({action:'luma.ask',input:{}})
  await assert.rejects(sent.result,{code:'unreachable'})
  assert.deepEqual(clock.slept.slice(0,7),[500,1000,2000,4000,8000,12000,12000])
  assert.ok(clock.now()<=120000)
  lost=false
  await sent.again()
  assert.ok(calls.every(c=>c.input.key==='k1'))
})

test('a key handed in as input.key is used and stands beside the input, not in it',async()=>{
  const {createClient}=await load()
  const {calls,send}=recorder(()=>run('done'))
  const client=createClient({send,surface:'app',clock:runningClock(),uuid:()=>assert.fail('minted')})
  const sent=client.ask({action:'luma.ask',input:{text:'a',key:'outbox'},wait:0,review:true})
  await sent.result
  assert.equal(sent.key,'outbox')
  assert.deepEqual(calls[0].input,{action:'luma.ask',input:{text:'a'},key:'outbox',wait:0,review:true})
})

test('a lost answer is sent again, and answer names the card and its digest',async()=>{
  const {createClient}=await load()
  const {calls,send}=recorder(n=>n===1?failure():run('done'))
  const client=createClient({send,surface:'app',clock:runningClock()})
  await client.answer({handoff:'hand_1',digest:'d'},'approve',{shown:['s']})
  assert.equal(calls.length,2)
  for(const call of calls) assert.deepEqual(call.input,{handoff:'hand_1',digest:'d',decision:'approve',shown:['s']})
})

test('a stream whose events come twice, out of order or after a gap gives the text once, and the text of result takes the place of what the deltas gave',async()=>{
  const {createClient,reduce}=await load()
  const pages=[
    run('running',[event(3,'delta','lo '),event(2,'delta','Hel')],'c1'),
    run('running',[event(3,'delta','lo '),event(7,'delta','wor')],'c2'),
    run('running',[],'c3'),
    run('done',[event(7,'delta','wor'),event(9,'delta','ld')],'c4'),
    // The page of a final run did not hold everything: the rest comes with the next read.
    run('done',[event(10,'result',{receipt:'r',text:'Hello, world.'})],'c5')
  ]
  const {calls,send}=recorder(n=>pages[n-1]??run('done',[],'c5'))
  const client=createClient({send,surface:'app',clock:runningClock()})
  let turn
  const seen=[], texts=[]
  const last=await client.follow('op_1',{on:events=>{
    for(const e of events){seen.push(e.value.seq);turn=reduce(turn,e);texts.push(turn.text)}
  }})
  assert.equal(last.state,'done')
  assert.deepEqual(seen,[2,3,7,9,10])
  assert.deepEqual(texts,['Hel','Hello ','Hello wor','Hello world','Hello, world.'])
  assert.equal(turn.final,true)
  assert.deepEqual(calls[0].input,{operation:'op_1',cursor:'start',wait:25})
  assert.deepEqual(calls.slice(1,4).map(c=>c.input.cursor),['c1','c2','c3'])
  assert.equal(reduce(turn,event(4,'delta','again')),turn)
})

test('reduce takes cards, state and usage, changes no turn in place, and a result without text keeps the text',async()=>{
  const {reduce}=await load()
  const start=reduce(undefined,event(1,'delta','a'))
  let turn=reduce(start,event(2,'handoff',{handoff:'hand_1',class:'start'}))
  turn=reduce(turn,event(3,'state',{of:'run',from:'running',to:'waiting'}))
  turn=reduce(turn,event(4,'usage',{input:1}))
  turn=reduce(turn,event(5,'result',{receipt:'r',text:null}))
  assert.deepEqual({text:turn.text,final:turn.final,state:turn.state,cards:turn.cards,usage:turn.usage},
    {text:'a',final:false,state:'waiting',cards:['hand_1'],usage:{input:1}})
  assert.deepEqual(start.cards,[])
})

test('follow resolves for a waiting run and goes on for a paused one',async()=>{
  const {createClient}=await load()
  const pages=[run('blocked',[],'c1'),run('waiting',[event(1,'handoff',{handoff:'h'})],'c2')]
  const {calls,send}=recorder(n=>pages[n-1])
  const client=createClient({send,surface:'app',clock:runningClock()})
  assert.equal((await client.follow('op_1',{})).state,'waiting')
  assert.equal(calls.length,2)
})

test('a hidden page has no open read and goes on from its cursor. In the portal two reads are 600 ms apart, and one minute of follow makes at most 100 requests',async()=>{
  const {createClient}=await load()
  const document=globalThis.document=fakeDocument()
  try{
    const clock=runningClock()
    const at=[]
    const stop=new AbortController()
    const {calls,send}=recorder(n=>{
      at.push(clock.now())
      if(clock.now()>=60000) stop.abort()
      return run('running',[],'c'+n)
    })
    const client=createClient({send,surface:'portal',clock})
    await assert.rejects(client.follow('op_1',{signal:stop.signal}),{name:'AbortError'})
    assert.equal(at[1]-at[0],600)
    assert.ok(at.filter(t=>t<60000).length<=100)

    // A held read that is open when the page hides is ended, and none starts until it shows again.
    const open=[]
    const held=createClient({surface:'app',clock:runningClock(),send:(entry,input,{signal})=>{
      open.push({input,signal})
      return open.length===1?Promise.resolve(run('running',[],'seen'))
        :open.length===2?new Promise(()=>{}):Promise.resolve(run('done',[],'end'))
    }})
    const followed=held.follow('op_1',{})
    await turns()
    document.show(true)
    await turns()
    assert.equal(open.length,2)
    assert.equal(open[1].signal.aborted,true)
    document.show(false)
    await followed
    assert.equal(open[2].input.cursor,'seen')
    assert.equal(document.listeners.size,0)
  }finally{ delete globalThis.document }
})

test('a read that was refused with 429 is followed by the next one after 15 seconds',async()=>{
  const {createClient}=await load()
  const clock=runningClock()
  const {send}=recorder(n=>n===1?failure(429,'slow'):run('done'))
  await createClient({send,surface:'app',clock}).follow('op_1',{})
  assert.deepEqual(clock.slept,[15000])
})

test('close ends every read and refuses later calls with code closed',async()=>{
  const {createClient}=await load()
  const client=createClient({surface:'app',clock:runningClock(),send:()=>new Promise(()=>{})})
  const followed=client.follow('op_1',{})
  const sent=client.ask({action:'luma.ask',input:{}})
  await turns()
  client.close()
  await assert.rejects(followed,{code:'closed'})
  await assert.rejects(sent.result,{code:'closed'})
  await assert.rejects(client.call('describe',{}),{code:'closed'})
  await assert.rejects(client.ask({action:'luma.ask',input:{}}).result,{code:'closed'})
  await assert.rejects(client.follow('op_1',{}),{code:'closed'})
})

test("call hands long 'file' to send as it is, on every try, and it never stands in the body",async()=>{
  const {createClient}=await load()
  const {calls,send}=recorder(n=>n<3?failure(503):{value:'kept'})
  const client=createClient({send,surface:'portal',clock:runningClock()})
  assert.equal(await client.call('notes.file',{part:1},{long:'file'}),'kept')
  assert.equal(calls.length,3)
  for(const call of calls){
    assert.equal(call.long,'file')
    assert.deepEqual(call.input,{part:1})
  }
})
