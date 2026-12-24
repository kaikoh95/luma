// A paired machine's whole list and its reasoning calls, over the real
// PairedAgents and GoalHost. The provider link on each side is made up, and the
// values it hands in are plain data in the forms of Contracts 5.8 and 5.9.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setImmediate as settle} from 'node:timers/promises'
import {GoalHost,PairedAgents} from '../hub/paired-agents.js'
import {planningPreview,reviewProof} from '../hub/paired-browser.js'
import {createPaired} from '../hub/model-paired.js'

const bytes=value=>Buffer.byteLength(JSON.stringify(value))
const revision='a'.repeat(64)

const row=(i,patch={})=>({provider:'codex',type:'cli',model:'model-'+i,effort:null,efforts:['low','high'],
  holds:['reasoning-only','machine-run'],permissions:['default','read'],takes:{images:false,audio:false,tools:false,schema:true},
  context:32768,cap:'metered',bridge:false,relaysPrompts:false,reportedMode:null,revision:'b'.repeat(24),
  found:'yes',ready:'unknown',available:'yes',reason:null,to:'c'.repeat(24),...patch})

const usage={type:'usage',input:5,cacheRead:0,cacheWrite:0,output:3,reasoning:'unknown',source:'provider'}
const answer=(call,text='Done')=>({v:1,call,events:[{type:'delta',text},usage,{type:'reply',text,use:[]}]})

const providers=Array.from({length:150},(_,i)=>({id:'local:'+i,service:'local',serviceName:'Local',
  name:'Local · '+'模型'.repeat(24)+i,kind:'model',external:false}))

// One coordinator and one host, with the wire between them as JSON.
function world(t,{rows=[],rowsRevision='r1',coordinatorLink=true,hostLink=true,think,list,device:patch={}}={}){
  const target=randomUUID()
  const device={id:target,name:'Studio',platform:'macos',accountId:'owner',...patch}
  const seen=[],adverts=[],thinks=[],sent=[],asked=[]
  const table={revision:rowsRevision,routes:rows}
  const remote={clipOwner:id=>id===target?device:undefined}
  if(coordinatorLink) remote.providerLink={seen:id=>seen.push(id),advert:(id,inventory)=>adverts.push({id,...inventory})}
  let coordinator=new PairedAgents(remote)
  const view={revision,defaultProvider:'local:0',providers:list||[{id:'local:0',name:'Local',kind:'model',external:false}]}
  const agent={state:()=>({enabled:true}),revision:'1',chatProviders:async()=>view}
  const handoffs={view:()=>null,browserControl:()=>null}
  const sessions={active:new Set(),closed:false,handoffs,maxDelegates:4,
    ask:async(...args)=>{asked.push(args);return {}},stop(){},status:()=>({session:{state:'running'}})}
  const local={agent,sessions}
  if(hostLink) local.providerLink={
    rows:()=>table,
    think:async(input,signal)=>{thinks.push({input,signal});return think?think(input,signal):answer(input.call)}
  }
  let wakes=0,drop=0
  const host=new GoalHost(local,()=>wakes++)
  t.after(()=>{host.disconnect();coordinator.close()})
  const state={self:target,account:{id:'owner',role:'owner'},devices:[device]}
  const link={info:{hostGoals:true,id:target},call:async(op,data)=>{
    if(op!=='agent' || data.op!=='machinePoll') return {ready:false}
    const wire=JSON.parse(JSON.stringify(data))
    const entry={data:wire}
    sent.push(entry)
    const {op:_,...body}=wire
    entry.response=JSON.parse(JSON.stringify(coordinator.poll(target,body)))
    if(drop){drop--;throw new Error('Lost reply')}
    return entry.response
  }}
  const poll=async()=>{
    await host.poll(link,state).catch(error=>{if(error.message!=='Lost reply') throw error})
    await settle()
    return sent.at(-1)
  }
  return {target,device,seen,adverts,thinks,sent,asked,table,view,host,local,remote,poll,link,state,
    get coordinator(){return coordinator},
    restart(){coordinator.close();coordinator=new PairedAgents(remote)},
    loseReply(){drop++},
    get wakes(){return wakes}}
}

const pages=sent=>sent.filter(entry=>entry.data.inventoryV1).map(entry=>entry.data.inventoryV1)

const spec=(target,patch={})=>({call:randomUUID(),purpose:'reasoning-only',
  route:{host:target,provider:'codex',model:'model-1',effort:'low'},instructions:'chat',
  parts:[{name:'ask',text:'Hello',trusted:false}],tools:[],schema:null,...patch})

async function collect(iterator){
  const events=[]
  for await(const event of iterator) events.push(event)
  return events
}

const ask=(w,SPEC,signal=new AbortController().signal)=>
  collect(createPaired({think:(machine,THINK,stop)=>w.coordinator.think(machine,THINK,stop)}).ask(SPEC,{signal}))

async function until(w,check){
  for(let i=0;i<100;i++){
    if(check()) return
    await w.poll()
  }
  assert.fail('The polls never got there')
}

const ready=w=>until(w,()=>w.adverts.length)

test('300 routes arrive whole over the polls beside a full list of 15,000 bytes, a THOUGHT of 13,000 bytes, a surface and a steady row of updates: JSON of every poll is at most 16,384 bytes, each page at most 14,000, and today\'s first list is byte for byte that of before',async t=>{
  const rows=Array.from({length:300},(_,i)=>row(i))
  const before=world(t,{list:providers,coordinatorLink:false,hostLink:false})
  await before.poll()
  const w=world(t,{rows,list:providers,think:input=>{
    const fill=text=>({v:1,call:input.call,events:[{type:'reply',text,use:[]}]})
    return fill('x'.repeat(13000-bytes(fill(''))))
  }})
  const first=await w.poll()
  assert.equal(JSON.stringify(first.data.providers),JSON.stringify(before.sent[0].data.providers))
  assert.ok(bytes(first.data.providers)>14000 && bytes(first.data.providers)<=15000)
  assert.deepEqual(Object.keys(first.data),Object.keys(before.sent[0].data))

  // A running task of today, which the coordinator goes on calling active.
  const busy=randomUUID()
  const tab={id:randomUUID(),browserMode:'background',canControl:true,canPreview:true,tab:'b1'}
  const running={row:{agent:{rounds:1}},browserPreview:true}
  w.host.tasks.set(busy,running)
  const poll=w.coordinator.poll.bind(w.coordinator)
  w.coordinator.poll=(id,data)=>{const out=poll(id,data);return {...out,active:[...out.active,busy]}}

  await w.poll()
  const result=ask(w,spec(w.target))
  let surfaced=false
  for(let i=0;i<80 && !w.adverts.length;i++){
    if(i===3){
      w.local.sessions.handoffs.browserControl=()=>tab
      running.read={controller:new AbortController(),proof:reviewProof(busy,planningPreview(tab)),reply:{id:busy,note:'y'.repeat(9000)}}
    }
    await w.poll()
    surfaced||=!!w.sent.at(-1).data.surface
  }
  assert.equal((await result).at(-1).type,'reply')
  assert.ok(surfaced)
  assert.ok(w.sent.some(e=>e.data.done?.thoughtV1 && bytes(e.data.done.thoughtV1)===13000))
  assert.ok(w.sent.some(e=>e.data.update?.id===busy))
  for(const {data} of w.sent){
    assert.ok(bytes(data)<=16384)
    if(data.inventoryV1 || data.done?.thoughtV1) assert.ok(bytes(data)<=16000)
    if(data.inventoryV1){
      assert.ok(bytes(data.inventoryV1)<=14000)
      assert.ok(!data.providers && !data.done && !data.surface && !data.update)
      assert.equal(data.thinkV1,true)
    }else assert.equal(data.thinkV1,undefined)
  }
  assert.equal(w.adverts.length,1)
  assert.equal(w.adverts[0].complete,true)
  assert.equal(w.adverts[0].revision,'r1')
  assert.deepEqual(w.adverts[0].routes,rows)
})

test('new host with old coordinator, old host with new coordinator: today\'s tasks go on, no further page, and the reason says to update',async t=>{
  // A coordinator of before reads neither field and answers neither.
  const old=world(t,{rows:Array.from({length:100},(_,i)=>row(i)),coordinatorLink:false})
  for(let i=0;i<5;i++) await old.poll()
  assert.equal(pages(old.sent).length,1)
  assert.equal(old.sent.at(-1).response.inventoryV1,undefined)
  const job=old.coordinator.run({target:old.target,id:'local:0',providerRevision:revision},'Outline',new AbortController().signal)
  await until(old,()=>old.asked.length)
  assert.equal(old.asked[0][1].text,'Outline')
  job.catch(()=>{})

  // A host of before sends no page and says nothing.
  const w=world(t,{hostLink:false})
  await w.poll()
  await w.poll()
  assert.equal(pages(w.sent).length,0)
  assert.ok(w.sent.every(e=>e.data.thinkV1===undefined))
  await assert.rejects(w.coordinator.think(w.target,{v:1,call:'one'},new AbortController().signal),
    {code:'unsupported',message:'Update Luma on Studio'})
  assert.deepEqual(await ask(w,spec(w.target)),[{type:'refused',code:'unsupported',retryAfter:null}])
  w.coordinator.run({target:w.target,id:'local:0',providerRevision:revision},'Review',new AbortController().signal).catch(()=>{})
  await until(w,()=>w.asked.length)
  assert.equal(w.asked[0][1].text,'Review')
})

test('a revision that changes halfway drops the old pages. A row with a path, an address or an unknown field is dropped',async t=>{
  const w=world(t,{rows:Array.from({length:100},(_,i)=>row(i))})
  await w.poll()
  await w.poll()
  assert.equal(pages(w.sent).length,1)
  assert.equal(w.adverts.length,0)
  const good=[row(1),row(2,{model:'meta-llama/Llama-3.1:8b'})]
  const bad=[row(3,{path:'x'}),row(4,{model:'/Users/someone/model.gguf'}),row(5,{model:'http://10.0.0.2:8080/v1'}),
    row(6,{reason:'Start the server at localhost:11434.'}),row(7,{allowed:'yes'}),row(8,{context:'large'}),
    row(9,{model:'two\nlines'}),row(10,{model:'m'.repeat(257)}),row(11,{holds:['everything']}),row(12,{takes:{images:'no'}})]
  Object.assign(w.table,{revision:'r2',routes:[...good,...bad]})
  await ready(w)
  assert.equal(w.adverts.length,1)
  assert.equal(w.adverts[0].revision,'r2')
  assert.deepEqual(w.adverts[0].routes,good)

  Object.assign(w.table,{revision:'r3',routes:Array.from({length:401},(_,i)=>row(i))})
  await until(w,()=>w.adverts.length===2)
  assert.equal(w.adverts[1].routes.length,400)
  assert.equal(w.adverts[1].complete,false)
})

test('a call goes out once: a lost reply, an ended lease and a new instance give lost and never a second delivery',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const never=()=>new Promise(()=>{})
  const delivered=w=>w.sent.filter(e=>e.response?.task?.thinkV1).length

  // The reply that carried the task is lost: the host goes on polling.
  const w=world(t,{rows:[row(1)]})
  await ready(w)
  const first=ask(w,spec(w.target))
  w.loseReply()
  await w.poll()
  for(let i=0;i<5;i++){t.mock.timers.tick(8000);await w.poll()}
  assert.deepEqual(await first,[{type:'lost'}])
  assert.equal(delivered(w),1)
  assert.equal(w.thinks.length,0)

  // A host that holds the call renews its lease for as long as it polls.
  const held=world(t,{rows:[row(1)],think:never})
  await ready(held)
  let done
  const second=ask(held,spec(held.target)).then(events=>done=events)
  await held.poll()
  for(let i=0;i<12;i++){t.mock.timers.tick(8000);await held.poll()}
  assert.equal(done,undefined)
  t.mock.timers.tick(36000)
  await second
  assert.deepEqual(done,[{type:'lost'}])
  assert.equal(delivered(held),1)

  const fresh=world(t,{rows:[row(1)],think:never})
  await ready(fresh)
  const third=ask(fresh,spec(fresh.target))
  await fresh.poll()
  fresh.host.disconnect()
  assert.equal(fresh.thinks[0].signal.aborted,true)
  await ready(fresh)
  for(let i=0;i<3;i++) await fresh.poll()
  assert.deepEqual(await third,[{type:'lost'}])
  assert.equal(delivered(fresh),1)
})

test('the host refuses a provider without consent there, and without hub.providerLink neither thinkV1 nor a page is said',async t=>{
  const w=world(t,{rows:[row(1)],think:input=>({v:1,call:input.call,events:[{type:'refused',code:'signed_out',retryAfter:null}]})})
  await ready(w)
  const result=ask(w,spec(w.target))
  await until(w,()=>w.sent.some(e=>e.data.done?.thoughtV1))
  assert.deepEqual(await result,[{type:'refused',code:'signed_out',retryAfter:null}])

  const plain=world(t,{rows:[row(1)],hostLink:false})
  for(let i=0;i<3;i++) await plain.poll()
  assert.ok(plain.sent.every(e=>e.data.thinkV1===undefined && e.data.inventoryV1===undefined))

  // The link goes away on the host: the call ends by its lease, not by an answer.
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const closed=world(t,{rows:[row(1)]})
  await ready(closed)
  delete closed.local.providerLink
  const call=ask(closed,spec(closed.target))
  for(let i=0;i<6;i++){t.mock.timers.tick(8000);await closed.poll()}
  assert.deepEqual(await call,[{type:'lost'}])
  assert.equal(closed.thinks.length,0)
})

test('a call starts no turn, tool or handoff on the host, and 13,001 bytes are refused before sending',async t=>{
  const w=world(t,{rows:[row(1)]})
  await ready(w)
  const handoffs=w.local.sessions.handoffs
  let touched=0
  handoffs.view=handoffs.browserControl=handoffs.respond=()=>{touched++;return null}
  const SPEC=spec(w.target,{tools:[{name:'look_up',description:'Look',schema:{type:'object'}}]})
  const result=ask(w,SPEC)
  await until(w,()=>w.sent.some(e=>e.data.done?.thoughtV1))
  assert.deepEqual(await result,[usage,{type:'reply',text:'Done',use:[]}])
  assert.deepEqual(w.thinks[0].input,{v:1,call:SPEC.call,provider:'codex',model:'model-1',effort:'low',
    parts:SPEC.parts,tools:SPEC.tools,schema:null})
  assert.equal(w.asked.length,0)
  assert.equal(touched,0)

  const sized=size=>{
    const SPEC=spec(w.target,{parts:[{name:'ask',text:'',trusted:false}]})
    const THINK={v:1,call:SPEC.call,provider:'codex',model:'model-1',effort:'low',parts:SPEC.parts,tools:[],schema:null}
    SPEC.parts[0].text='x'.repeat(size-bytes(THINK))
    return SPEC
  }
  let queued=0
  const adapter=createPaired({think:async(machine,THINK)=>{queued++;return answer(THINK.call)}})
  assert.deepEqual(await collect(adapter.ask(sized(13001),{signal:new AbortController().signal})),
    [{type:'refused',code:'too_large',retryAfter:null}])
  assert.equal(queued,0)
  await collect(adapter.ask(sized(13000),{signal:new AbortController().signal}))
  assert.equal(queued,1)
})

test('a member, a shared, a web and a phone device are neither asked nor believed',async t=>{
  for(const patch of [{accountId:'member'},{shared:true},{platform:'web'},{platform:'ios'},{platform:'android'}]){
    const w=world(t,{rows:[row(1)]})
    await ready(w)
    Object.assign(w.device,patch)
    const counts=[w.adverts.length,w.seen.length]
    assert.throws(()=>w.coordinator.poll(w.target,{instance:w.host.instance,revision,thinkV1:true,
      inventoryV1:{revision:'r9',index:0,of:1,routes:[row(9)]}}),{status:403})
    assert.deepEqual([w.adverts.length,w.seen.length],counts)
    assert.deepEqual(await ask(w,spec(w.target)),[{type:'refused',code:'unavailable',retryAfter:null}])
  }
})

test('a coordinator that restarts and asks for the list anew gets the pages from 0. Each accepted poll calls seen',async t=>{
  const w=world(t,{rows:Array.from({length:100},(_,i)=>row(i))})
  await w.poll()
  await w.poll()
  assert.equal(w.seen.length,2)
  assert.ok(w.wakes>0)
  w.restart()
  const seen=w.seen.length
  const refused=await w.poll()
  assert.equal(refused.response.refresh,true)
  assert.equal(w.seen.length,seen)
  const at=w.sent.length
  await ready(w)
  assert.ok(w.sent[at].data.providers)
  assert.equal(pages(w.sent.slice(at))[0].index,0)
  assert.equal(w.adverts[0].routes.length,100)
  assert.equal(w.seen.length,seen+w.sent.length-at)
})

test('a stopped call leaves the active list and ends on the host, with no further event',async t=>{
  const w=world(t,{rows:[row(1)],think:()=>new Promise(()=>{})})
  await ready(w)
  const stop=new AbortController()
  const result=ask(w,spec(w.target),stop.signal)
  await w.poll()
  stop.abort()
  assert.deepEqual(await result,[])
  await w.poll()
  assert.equal(w.thinks[0].signal.aborted,true)
})

test('a THOUGHT too long for one poll is refused with its usage kept',async t=>{
  const w=world(t,{rows:[row(1)],think:input=>answer(input.call,'x'.repeat(14000))})
  await ready(w)
  const result=ask(w,spec(w.target))
  await until(w,()=>w.sent.some(e=>e.data.done?.thoughtV1))
  assert.deepEqual(await result,[usage,{type:'refused',code:'too_large',retryAfter:null}])
})
