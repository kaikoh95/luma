// Contract P: the simulator's ports other than products. All synthetic: no network, no home folder, no process.
import test from 'node:test'
import assert from 'node:assert/strict'
import {clock,realClock,random} from './simulator/clock.js'
import {player,collect,all} from './simulator/evidence.js'
import {machines} from './simulator/machines.js'
import {models} from './simulator/models.js'
import {web,presence,authority} from './simulator/web.js'
import {savedList,exchange,lessons,oldApp,closedHub} from './simulator/stubs.js'
import {createStore} from './simulator/store.js'
import {createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {createExecutor} from '../hub/engine-executor.js'
import {guard} from '../hub/engine-fence.js'
import {openJournal} from '../hub/engine-journal.js'
import {createBridge} from '../hub/engine-bridge.js'
import {limits,moves,contractVersion} from '../hub/engine-contract.js'

const start=1800000000000
const settle=()=>new Promise(setImmediate)

test('time moves only when told',async()=>{
  const time=clock({at:start}), seen=[]
  time.sleep(2000).then(()=>seen.push('two'))
  const stop=time.every(1000,()=>seen.push('tick '+(time.now()-start)))
  time.sleep(500).then(async()=>{ seen.push('half'); await time.sleep(700); seen.push('after') })
  await new Promise(resolve=>setTimeout(resolve,20))
  assert.equal(time.now(),start)
  assert.deepEqual(seen,[])
  await time.advance(2000)
  assert.equal(time.now(),start+2000)
  // what falls due runs in order, a sleep that was started on the way included
  assert.deepEqual(seen,['half','tick 1000','after','two','tick 2000'])
  stop()
  await time.advance(5000)
  assert.equal(seen.length,5)
  const later=time.skew(60000)
  assert.equal(later.now(),time.now()+60000)
  const cut=new AbortController()
  let woke=false
  time.sleep(100000,cut.signal).then(()=>{ woke=true })
  cut.abort()
  await settle()
  assert.equal(woke,true)
  assert.equal(typeof realClock().advance,'undefined')
  assert.deepEqual(random(3)(48),random(3)(48))
  assert.notDeepEqual(random(3)(24),random(4)(24))
})

// ---- machines
const id=n=>'a11ce000-0000-4000-8000-00000000000'+n
const route=(host,extra={})=>({id:'route-'+host.slice(-1),provider:'claude',connection:'pc',type:'cli',host,
  model:'made-up-model',effort:null,holds:['machine-run'],permissions:['default'],revision:'r1',found:'yes',ready:'yes',
  allowed:'yes',available:'yes',reason:null,bridge:true,...extra})
const machine=(n,script={})=>({id:id(n),name:'Workshop',account:'owner-account',class:'desktop',hosts:true,shared:false,
  providers:[route(id(n))],state:'online',script})

const launchOf=(operation,host,extra={})=>({v:1,operation,run:'run_1',step:0,machine:host,provider:'claude',
  connection:'pc',action:'tasks.run',version:1,target:{kind:'machine',id:host,revision:null},digest:'sha256:'+operation,
  requester:{kind:'coordinator'},actor:{kind:'coordinator'},workspace:'w',goal:'Synthetic goal',continuity:null,
  inputs:[],model:'made-up-model',effort:null,mode:'default',permission:'default',routeRevision:'r1',
  budget:{calls:8,wallMs:600000,outputBytes:1000,hold:'soft'},epoch:7,deadline:start+600000,lostContactMs:35000,
  needsApprover:false,approver:null,bridge:'none',resultTo:{chat:'chat_1',turn:null},...extra})
const commandOf=(operation,host,extra={})=>({v:1,operation,run:'run_1',step:0,action:'devices.run',version:1,
  target:{kind:'machine',id:host,revision:null},digest:'sha256:'+operation,input:{},requester:{kind:'coordinator'},
  actor:{kind:'coordinator'},workspace:'w',base:null,policy:{},epoch:7,deadline:start+600000,receiptId:'rcpt_1',
  attempt:1,needsApprover:false,approver:null,...extra})

function world(list,{schedule=[],bridgeCall=async()=>({state:'done'})}={}){
  const time=clock({at:start})
  const fleet=machines(list,{clock:time,schedule,executor:createExecutor,limits,epoch:7,bridgeCall})
  const send=(to,op,body,n=op)=>fleet.link.send(to,{id:'msg_'+n,op,body})
  return {time,fleet,send}
}
const progress={type:'progress',afterMs:100,text:'Working.'}
const report={type:'report',afterMs:100,text:'Passed.',outcome:'reported',files:[]}
const line=(nth,events,extra={})=>({for:{case:'synthetic',nth},events,keeps:true,outcome:'reported',...extra})

test('each fault fires where it says, and one that never fires fails the test',async()=>{
  const row=(hop,message,nth,what,extra={})=>({hop,message,nth,what,ms:0,for:'all',holds:null,...extra})
  const faults=player([row('hub-executor','do',2,'drop-request'),row('hub-executor','do',3,'drop-reply'),
    row('hub-executor','lookup',1,'delay',{ms:5000}),row('hub-executor','withdraw',1,'repeat'),
    row('surface-hub','answer',1,'drop-reply')])
  const {time,fleet,send}=world([machine(1)],{schedule:faults})
  assert.equal((await send(id(1),'do',commandOf('op_a',id(1)))).ok,true)
  await assert.rejects(send(id(1),'do',commandOf('op_b',id(1))),/no_reply/)
  assert.equal(fleet.counts().effects,1)
  await assert.rejects(send(id(1),'do',commandOf('op_c',id(1))),/no_reply/)
  assert.equal(fleet.counts().effects,2)
  let found=null
  send(id(1),'lookup',{operation:'op_c'}).then(reply=>{ found=reply })
  await time.advance(4999)
  assert.equal(found,null)
  await time.advance(1)
  await settle()
  assert.equal(found.found,'receipt')
  assert.equal((await send(id(1),'withdraw',{operation:'op_d'})).state,'withdrawn')
  assert.deepEqual(faults.used().map(row=>[row.hop,row.message]),[['surface-hub','answer']])
  assert.throws(()=>assert.deepEqual(faults.used(),[]))
  assert.equal(faults.play('surface-hub','answer').what,'drop-reply')
  assert.deepEqual(faults.used(),[])
})

test('effects are counted where they happen',async()=>{
  const {time,fleet,send}=world([machine(1,{provider:[line(1,[progress,report])],
    effects:[{for:{action:'devices.run',nth:2},outcome:'failed',proof:'accepted_by_os',afterMs:0}]})])
  const first=await send(id(1),'do',commandOf('op_a',id(1)))
  const again=await send(id(1),'do',commandOf('op_a',id(1)))
  assert.equal(again.receipt.id,first.receipt.id)
  assert.equal((await send(id(1),'do',commandOf('op_b',id(1)))).receipt.outcome,'failed')
  await send(id(1),'launch',{launch:launchOf('op_l',id(1)),capability:null})
  await send(id(1),'launch',{launch:launchOf('op_l',id(1)),capability:null})
  await time.advance(1000)
  const counts=fleet.counts()
  assert.deepEqual([counts.effects,counts.launches,counts.prompts,counts.stops],[2,1,0,0])
  assert.deepEqual(counts.byOperation.op_a,{effects:1,launches:0,prompts:0,stops:0})
  assert.deepEqual(counts.byOperation.op_l,{effects:0,launches:1,prompts:0,stops:0})
})

// ---- models
const call=(n,extra={})=>({call:'call_'+n,purpose:'reasoning-only',route:route(id(1)),instructions:'reasoning-1',
  parts:[{name:'wrapper',text:'Synthetic canary-word',trusted:true}],tools:[{name:'look_up'}],schema:null,...extra})
const usage={input:9,cacheRead:0,cacheWrite:0,output:4,reasoning:0,source:'provider'}
const said=(nth,extra)=>({for:{purpose:'reasoning-only',case:'synthetic',nth},answer:'reply',text:'Hello.',use:[],
  deltas:['Hel','lo.'],kept:false,usage,retryAfter:null,ms:0,...extra})
const drain=async iterator=>{ const out=[]; for await(const event of iterator) out.push(event); return out }

test('a model call with no script line fails',async()=>{
  const port=models([said(1)])
  const events=await drain(port.call(call(1),new AbortController().signal))
  assert.deepEqual(events.map(event=>event.type),['delta','delta','usage','reply'])
  assert.deepEqual(events.at(-1),{type:'reply',text:'Hello.',use:[]})
  await assert.rejects(drain(port.call(call(2),new AbortController().signal)),/no script line/)
  assert.equal(port.unscripted().length,1)
  assert.equal(port.seen()[0].parts[0].name,'wrapper')
  assert.deepEqual(port.seen()[0].tools,['look_up'])
  assert.equal(port.has('canary-word'),true)
  assert.equal(port.has('absent-word'),false)

  const time=clock({at:start})
  const slow=models([said(1,{kept:true,ms:5000}),said(2,{answer:'lost'})],{clock:time,
    schedule:[{hop:'hub-model',message:'call',nth:2,what:'drop-reply',ms:0,for:'all',holds:null}]})
  const cut=new AbortController()
  const pending=drain(slow.call(call(1),cut.signal))
  await settle()
  assert.deepEqual(slow.kept('call_1'),{type:'reply',text:'Hello.',use:[]})
  cut.abort()
  assert.equal((await pending).some(event=>event.type==='reply'),false)
  assert.equal((await drain(slow.call(call(2),new AbortController().signal))).at(-1).type,'lost')
  assert.equal(slow.kept('call_2'),null)
})

// ---- web, presence, authority
test('an unsafe address is refused before a fetch',async()=>{
  const moved='https://garden.example/moved'
  const port=web([{address:'https://garden.example/plan',title:'Plan',text:'Sow in spring.'},
    {address:moved,redirect:'https://127.0.0.1/x'},
    {address:'https://inside.example/',resolves:'10.0.0.8',text:'Never read.'}],{clock:clock({at:start})})
  for(const address of ['https://garden.example/plan?q=1','https://garden.example/plan#top',
    'https://garden.example:443/plan','https://name:secret@garden.example/plan','https:///name:secret@example.com/',
    'http://garden.example/plan','https://127.0.0.1/','https://router.local/','https://garden.example/login',
    'https://garden.example/'+'a/'.repeat(260),'https://garden.example/x/../plan']){
    assert.deepEqual(await port.fetch(address),{ok:false,code:'invalid_input'},address)
  }
  assert.equal(port.counts().fetches,0)
  const read=await port.fetch('https://garden.example/plan')
  assert.equal(read.ok,true)
  assert.equal(read.text,'Sow in spring.')
  assert.equal(read.bytes,14)
  assert.match(read.sha,/^sha256:[0-9a-f]{64}$/)
  assert.equal(read.at,start)
  assert.equal((await port.fetch('https://inside.example/')).ok,false)
  assert.equal((await port.fetch(moved)).ok,false)
  assert.equal((await port.fetch('https://garden.example/none')).code,'unsupported')

  const set={}, proofs=presence(set)
  assert.deepEqual(proofs.check({via:'app',proof:'os-prompt'}),{ok:true,proofClass:'os-prompt'})
  assert.equal(proofs.check({via:'portal',proof:null}).ok,false)
  set.app=false
  assert.deepEqual(proofs.check({via:'app',proof:'os-prompt'}),{ok:false,proofClass:'os-prompt'})
  const fence=authority({epoch:7,revocations:[]})
  fence.raise()
  fence.revoke({id:'rev_1',connection:'conn_1',to:'ended',reason:'synthetic'})
  assert.equal(fence.epoch(),8)
  assert.equal(fence.revocations().length,1)
})

test('a machine takes the highest epoch that a message brought',async()=>{
  const {fleet,send}=world([machine(1),machine(2)])
  assert.equal((await send(id(1),'do',commandOf('op_a',id(1),{epoch:6}))).code,'coordinator_offline')
  assert.equal((await send(id(1),'do',commandOf('op_b',id(1),{epoch:9}))).ok,true)
  assert.equal((await send(id(1),'do',commandOf('op_c',id(1),{epoch:8}))).code,'coordinator_offline')
  assert.equal((await send(id(1),'launch',{launch:launchOf('op_d',id(1),{epoch:8})})).code,'coordinator_offline')
  assert.equal((await send(id(2),'do',commandOf('op_e',id(2),{epoch:7}))).ok,true)
  assert.equal(fleet.machine(id(1)).authority.epoch(),9)
})

// ---- stubs
test('a waiting exchange and a saved list ask the gate before they answer',async()=>{
  const asked=[]
  let gate={ok:true}
  const check=async point=>{ asked.push(point); return gate }
  const list=savedList({tools:['luma_status','notes_read'],allowed:['notes_read'],check})
  assert.deepEqual(await list.list(),{ok:true,tools:['notes_read']})
  const waiting=exchange({check})
  let answered=null
  waiting.waiting.then(value=>{ answered=value })
  await settle()
  assert.equal(answered,null)
  assert.deepEqual(asked,['held'])
  gate={ok:false,code:'ended'}
  assert.deepEqual(await waiting.release(),{ok:false,code:'ended'})
  await settle()
  assert.deepEqual(answered,{ok:false,code:'ended'})
  assert.deepEqual(await list.list(),{ok:false,code:'ended'})
  assert.deepEqual(asked,['held','send','held'])
  assert.equal((await oldApp().call()).code,'update_needed')
  assert.equal((await closedHub({carried:true}).call()).code,'coordinator_offline')
  assert.equal((await closedHub().call()).code,'luma_not_running')
  collect({check:'synthetic',logs:['a line'],activity:[],results:[],requests:[]})
  assert.equal(all().at(-1).check,'synthetic')
})

test('a provider script calls a tool through the bridge',async()=>{
  const calls=[]
  const tool={type:'tool',afterMs:100,tool:'notes_draft',input:{note:'synthetic'}}
  const {time,send}=world([machine(1,{provider:[line(1,[progress,tool,report])]})],
    {bridgeCall:async(channel,use)=>{ calls.push({channel,use}); return {state:'done'} }})
  await send(id(1),'launch',{launch:launchOf('op_l',id(1),{bridge:'fd'}),capability:'made-up-capability'})
  await time.advance(1000)
  assert.equal(calls.length,1)
  assert.equal(calls[0].channel.via,'bridge')
  assert.equal(calls[0].channel.capability,'made-up-capability')
  assert.deepEqual(Object.keys(calls[0].channel.peer),['pid','path'])
  assert.deepEqual(calls[0].use,{tool:'notes_draft',input:{note:'synthetic'}})
  const seen=await send(id(1),'poll',{operation:'op_l',after:0})
  assert.deepEqual(seen.events.map(event=>event.type),['progress','report'])
  assert.equal(seen.state,'ended')
})

test('the filer files a lesson for an ordinary turn and none for one marked not for learning',async()=>{
  const time=clock({at:start})
  const journal=openJournal({store:createStore({clock:time}),clock:time,moves,versions:[contractVersion]})
  const ref={kind:'coordinator',id:id(1),account:'owner-account',machine:id(1),grant:'none',origin:'none'}
  const turn=(n,learn)=>journal.transact(()=>{
    const head={epoch:7,workspace:'w',account:'owner-account',requester:ref,run:'run_'+n,step:null,operation:'op_'+n}
    const text={id:'text_'+n,author:{kind:'owner',id:'owner-account',label:'none'},text:'{"text":"wish '+n+'"}',
      bytes:17,sha:'sha256:'+'0'.repeat(64)}
    return {entries:[
      {...head,type:'run.opened',chat:'chat_'+n,turn:'turn_'+n,kind:'turn',parent:null,contract:1,
        registry:'000000000000',asked:[0],deadline:null,automation:null,draftedBy:null},
      {...head,type:'operation.reserved',action:'luma.ask',version:1,target:{kind:'none',id:'none',revision:null},
        digest:'d'+n,input:text.id,chat:null,origin:'client',keySha:null,minted:false,separateFrom:null,deadline:null,
        base:null,commit:null,admission:{via:'app',connection:'none',grant:'none',epoch:7,registry:'000000000000',
          switches:null,standing:'owner',constellation:'c',review:false,at:start}},
      ...(learn?[]:[{...head,type:'event',name:'learn',value:false}]),
      {...head,type:'state',of:'run',from:'running',to:'done',reason:null}
    ],changes:[{table:'texts',id:text.id,value:text}],value:null}
  },{flush:true})
  const filer=lessons({journal})
  await turn(1,true)
  await turn(2,false)
  assert.deepEqual(filer.file().map(lesson=>lesson.run),['run_1'])
  assert.deepEqual(filer.file(),[])
  assert.equal(filer.all().length,1)
  assert.match(filer.all()[0].text,/wish 1/)
  journal.close()
})

test('one machine script gives the same losses twice',async()=>{
  const script={provider:[line(1,[progress,report],{keeps:false}),line(2,[progress],{outcome:'silent'})]}
  const play=async()=>{
    const faults=player([{hop:'hub-executor',message:'launch',nth:1,what:'drop-reply',ms:0,for:'all',holds:null}])
    const {time,fleet,send}=world([machine(1,structuredClone(script))],{schedule:faults})
    const lost=await send(id(1),'launch',{launch:launchOf('op_a',id(1))}).catch(error=>error.message)
    await send(id(1),'launch',{launch:launchOf('op_b',id(1))})
    await time.advance(2000)
    const a=await send(id(1),'lookup',{operation:'op_a'}), b=await send(id(1),'poll',{operation:'op_b',after:0})
    await send(id(1),'stop',{operation:'op_b'})
    await time.advance(2000)
    const stopped=await send(id(1),'poll',{operation:'op_b',after:0})
    return {lost,found:a.found,running:b.state,stopped:stopped.state,types:stopped.events.map(event=>event.type),
      counts:fleet.counts(),used:faults.used()}
  }
  const first=await play()
  assert.equal(first.lost,'no_reply')
  // the output was not kept, and the silent one never confirms its stop
  assert.equal(first.found,'reserved')
  assert.deepEqual([first.running,first.stopped,first.types],['running','stopping',['progress']])
  assert.deepEqual(await play(),first)
})

test('each port has the name and functions of the contract',async()=>{
  const has=(port,names)=>{ for(const name of names.split(' ')) assert.equal(typeof port[name],'function',name) }
  const time=clock({at:start})
  has(time,'now sleep every advance skew')
  has(realClock(),'now sleep every skew')
  assert.equal(random(1)(24).length,24)
  const {fleet}=world([machine(1)])
  has(fleet,'list add remove counts machine restart')
  has(fleet.link,'send')
  has(fleet.catalogue,'routes list machine consented installed refresh')
  has(models([]),'call kept seen has')
  has(web([]),'fetch counts')
  has(presence({}),'check')
  has(authority({epoch:1,revocations:[]}),'epoch revocations raise revoke')
  assert.equal(fleet.catalogue.routes(null).length,1)
  assert.equal(fleet.catalogue.routes(id(2)).length,0)
  assert.deepEqual(fleet.catalogue.machine(id(1)),{hosts:true,shared:false,class:'desktop',account:'owner-account',online:true,
    name:'Workshop',platform:null,load:null,actions:[],sessions:null,seenAt:null})
  assert.equal(fleet.catalogue.machine(id(2)),null)
  assert.equal(fleet.catalogue.consented(id(1),'claude'),true)
  assert.deepEqual(fleet.catalogue.installed(id(1),'claude'),{ok:true,reason:null})
  // discovery is a snapshot: a change at the machine shows in the catalogue after a refresh
  fleet.machine(id(1)).providers[0].revision='r2'
  assert.equal(fleet.catalogue.routes(id(1))[0].revision,'r1')
  await fleet.catalogue.refresh(id(1))
  assert.equal(fleet.catalogue.routes(id(1))[0].revision,'r2')
  fleet.add(machine(2))
  assert.equal(fleet.list().length,2)
  fleet.remove(id(2))
  assert.equal(fleet.list().length,1)
  // a restart keeps the machine's store
  const send=(op,body)=>fleet.link.send(id(1),{id:'msg_1',op,body})
  await send('do',commandOf('op_a',id(1)))
  fleet.restart(id(1))
  assert.equal((await send('lookup',{operation:'op_a'})).found,'receipt')
})

test('a stop after a decline, or at a prompt, is still confirmed',async()=>{
  const prompt={type:'prompt',afterMs:100,prompt:'p1',text:'May it write?',choices:[],expires:start+60000}
  const stopped={type:'stopped',afterMs:500}
  const {time,fleet,send}=world([machine(1,{provider:[line(1,[prompt,stopped],{outcome:'silent'}),line(2,[prompt])]})])
  const ended=async operation=>(await send(id(1),'poll',{operation,after:0})).state
  await send(id(1),'launch',{launch:launchOf('op_a',id(1))})
  await time.advance(100)
  await send(id(1),'answer',{operation:'op_a',prompt:'p1',decision:'decline',choice:null,expired:false})
  await send(id(1),'stop',{operation:'op_a'})
  await time.advance(1000)
  assert.equal(await ended('op_a'),'ended')
  await send(id(1),'launch',{launch:launchOf('op_b',id(1))})
  await time.advance(100)
  await send(id(1),'stop',{operation:'op_b'})
  await time.advance(1000)
  assert.equal(await ended('op_b'),'ended')
  assert.equal(fleet.counts().stops,2)
})

test('after a decline nothing is played before the stop, and no stop is confirmed unasked',async()=>{
  const prompt={type:'prompt',afterMs:100,prompt:'p1',text:'May it write?',choices:[],expires:start+60000}
  const tool={type:'tool',afterMs:100,tool:'notes_draft',input:{}}
  const calls=[]
  const {time,send}=world([machine(1,{provider:[line(1,[prompt,tool,report]),
    line(2,[prompt,{type:'stopped',afterMs:100}]),line(3,[progress,{type:'stopped',afterMs:100}])]})],
    {bridgeCall:async()=>{ calls.push(1); return {state:'done'} }})
  const seen=async operation=>{
    const reply=await send(id(1),'poll',{operation,after:0})
    return [reply.state,reply.events.map(event=>event.type)]
  }
  for(const [operation,expired] of [['op_a',false],['op_b',true]]){
    await send(id(1),'launch',{launch:launchOf(operation,id(1),{bridge:'fd'}),capability:'made-up-capability'})
    await time.advance(100)
    await send(id(1),'answer',{operation,prompt:'p1',decision:'decline',choice:null,expired})
    await time.advance(5000)
    assert.deepEqual(await seen(operation),['running',['prompt']])
  }
  assert.equal(calls.length,0)
  await send(id(1),'launch',{launch:launchOf('op_c',id(1))})
  await time.advance(5000)
  assert.deepEqual(await seen('op_c'),['running',['progress']])
  await send(id(1),'stop',{operation:'op_c'})
  await time.advance(100)
  assert.deepEqual(await seen('op_c'),['ended',['progress','stopped']])
})

test('a refusal with no usage sends none, and a short script is told',async()=>{
  const port=models([said(1,{answer:'refused',usage:null,retryAfter:1000})])
  const events=await drain(port.call(call(1),new AbortController().signal))
  assert.deepEqual(events.filter(event=>event.type!=='delta'),
    [{type:'refused',code:'limit_reached',retryAfter:1000}])
  const {fleet,send}=world([machine(1,{provider:[]})])
  assert.deepEqual(fleet.unscripted(),[])
  await send(id(1),'launch',{launch:launchOf('op_a',id(1))})
  assert.deepEqual(fleet.unscripted(),[{operation:'op_a',provider:'claude',nth:1}])
})

test('the bridge serves the peer that came first and refuses another one',async()=>{
  const bridge=createBridge({random:random(1),clock:clock({at:start})})
  const {capability}=bridge.open({run:'run_1',epoch:7,connection:null})
  const tool=extra=>({type:'tool',afterMs:100,tool:'notes_draft',input:{},...extra})
  const served=[]
  const {time,send}=world([machine(1,{provider:[line(1,[tool(),tool(),
    tool({peer:{pid:9,path:'/synthetic/other'}}),tool({peer:null}),report])]})],
    {bridgeCall:async channel=>{ served.push(bridge.find(channel.capability,channel.peer).ok); return {state:'done'} }})
  await send(id(1),'launch',{launch:launchOf('op_a',id(1),{bridge:'fd'}),capability})
  await time.advance(1000)
  assert.deepEqual(served,[true,true,false,false])
})

// ---- the options of step 3: effects, may and presence
const no={ok:false,state:'blocked',code:'not_found'}
const tabCommand=(operation,host)=>commandOf(operation,host,{target:{kind:'tab',id:'handle-1',revision:1},
  input:{machine:host}})

test('a machine with an effect of its own runs it, and the others keep their script',async()=>{
  const ran=[], asked=[]
  let there=null
  const own={
    ready:()=>there,
    async perform(command,{may}){
      ran.push([command.operation,may()])
      return {outcome:'done',proof:'dispatched',revision:null,evidence:null,data:[]}
    }
  }
  const script={effects:[{for:{action:'devices.run',nth:1},outcome:'failed',proof:'accepted_by_os',afterMs:0}]}
  const time=clock({at:start})
  const fleet=machines([machine(1,script),machine(2,script)],{clock:time,schedule:[],executor:createExecutor,limits,
    epoch:7,bridgeCall:async()=>({}),effects:{[id(1)]:own},may:operation=>{ asked.push(operation); return {ok:true} }})
  const send=(to,body)=>fleet.link.send(to,{id:'msg_do',op:'do',body})
  assert.equal((await send(id(1),tabCommand('op_a',id(1)))).receipt.proof,'dispatched')
  assert.deepEqual(ran,[['op_a',{ok:true}]])
  assert.deepEqual(asked,['op_a'])
  // the other machine plays its script, whose first line is still unused, and asks nothing
  assert.equal((await send(id(2),commandOf('op_b',id(2)))).receipt.outcome,'failed')
  assert.deepEqual(asked,['op_a'])
  assert.equal(fleet.counts().effects,2)
  assert.equal(fleet.counts().byOperation.op_a.effects,1)
  fleet.restart(id(1))
  there='not_found'
  assert.deepEqual(await send(id(1),tabCommand('op_c',id(1))),{ok:false,code:'not_found'})
  there=null
  assert.equal((await send(id(1),tabCommand('op_c',id(1)))).ok,true)
  assert.equal(ran.length,2)
})

// An engine in the place of the file, so that what the world asks of it can be seen.
const engineWith=extra=>{
  const made=[]
  return {made,module:{createEngine({ports}){
    const engine={ports,recover:async()=>{},close(){},...extra(made.length)}
    made.push(engine)
    return engine
  }}}
}
const mayOf=(world,operation='op_unknown')=>world.machines.list()[0].authority.may({operation})

test('the world hands its machines the newest engine\'s may, or the one that was handed in',async()=>{
  const fixture=forEngine('machine-run','app')
  const engine=engineWith(at=>({may:operation=>({ok:false,state:'blocked',code:'engine '+at+' '+operation})}))
  const world=await createWorld({fixture,modules:{'hub/engine.js':engine.module}})
  assert.equal(mayOf(world).code,'engine 0 op_unknown')
  await world.restart({crash:false})
  assert.equal(mayOf(world).code,'engine 1 op_unknown')
  await world.close()
  const given=await createWorld({fixture,modules:{'hub/engine.js':engine.module},may:()=>({ok:true})})
  assert.deepEqual(mayOf(given),{ok:true})
  await given.close()
  const without=await createWorld({fixture,modules:{'hub/engine.js':engineWith(()=>({})).module}})
  assert.deepEqual(mayOf(without),no)
  await without.close()
})

test('the presence port that is handed in is the one the handoffs ask',async()=>{
  const asked=[]
  const port={check:channel=>{ asked.push(channel.via); return {ok:false,proofClass:'none'} }}
  let handed=null
  const world=await createWorld({fixture:forEngine('machine-run','app'),presence:port,
    modules:{'hub/engine-handoffs.js':{createHandoffs:options=>{ handed=options.presence; return {} }},
      'hub/engine.js':engineWith(()=>({})).module}})
  assert.equal(world.presence,port)
  assert.deepEqual(handed.check({via:'app',proof:'os-prompt'}),{ok:false,proofClass:'none'})
  assert.deepEqual(asked,['app'])
  await world.close()
})

test('a world without these options behaves as before',async()=>{
  const world=await createWorld({fixture:forEngine('machine-run','app')})
  assert.deepEqual(world.presence.check({via:'app',proof:'os-prompt'}),{ok:true,proofClass:'os-prompt'})
  const [{id:host}]=world.machines.list()
  const reply=await world.machines.link.send(host,{id:'msg_do',op:'do',
    body:commandOf('op_a',host,{epoch:world.authority.epoch(),deadline:world.clock.now()+60000})})
  assert.deepEqual([reply.receipt.outcome,reply.receipt.proof],['done','accepted_by_os'])
  assert.equal(world.machines.counts().effects,1)
  // no operation of the engine's: the engine says no, and so does a world whose engine cannot be asked
  assert.deepEqual(mayOf(world),no)
  await world.close()
})

test('with guard a message of an old epoch is refused for each of the eight ops. Without the option nothing changed',async()=>{
  const ops=['do','launch','poll','stop','answer','lookup','withdraw','acknowledge']
  const offline={ok:false,code:'coordinator_offline'}
  const heard=[]
  // The shipped guard, without the fence. What it saved lives as long as this one guard does.
  const guarded=(host,executor)=>{
    let saved={epoch:7,key:null}
    return guard({machine:host,workspace:'w',fence:false,root:null,load:()=>saved,save:value=>{ saved=value },
      executor:{receive:message=>{ heard.push(message.op); return executor.receive(message) }}})
  }
  const fleet=machines([machine(1)],{clock:clock({at:start}),schedule:[],executor:createExecutor,limits,epoch:7,
    bridgeCall:async()=>({}),guard:guarded})
  const send=(op,epoch,body={operation:'op_1'})=>fleet.link.send(id(1),{id:'msg_'+op,op,body,epoch})
  const epochOf=()=>fleet.machine(id(1)).authority.epoch()

  for(const op of ops) assert.deepEqual(await send(op,6),offline,op)
  assert.deepEqual(heard,[])
  for(const op of ops) await send(op,7).catch(()=>{})
  assert.deepEqual(heard,ops)
  // the guard's number is the machine's epoch, and a body says nothing about it
  await send('do',7,commandOf('op_a',id(1),{epoch:99}))
  assert.equal(epochOf(),7)
  await send('poll',8)
  assert.equal(epochOf(),8)

  fleet.restart(id(1))
  assert.equal(epochOf(),8)
  for(const op of ops) assert.deepEqual(await send(op,7),offline,op+' after a restart')
  assert.equal((await send('do',8,commandOf('op_b',id(1),{epoch:8}))).receipt.outcome,'done')

  // without the option a message needs no number, and the epoch is taken from a do as before
  const plain=world([machine(1)])
  assert.equal((await plain.send(id(1),'do',commandOf('op_c',id(1),{epoch:9}))).receipt.outcome,'done')
  assert.equal(plain.fleet.machine(id(1)).authority.epoch(),9)
})

test('a restored copy holds what leftBehind of Contract 4D writes',async()=>{
  const original=await createWorld({fixture:forEngine('greeting','app')})
  const restored=await original.copy('restore')
  assert.deepEqual(restored.parts.journal.view.setting('restored'),
    {backupAt:original.clock.now(),epoch:original.authority.epoch(),line:null,ancestry:[]})
  await restored.close()
  await original.close()
})
