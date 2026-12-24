import assert from 'node:assert/strict'
import test from 'node:test'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registry from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createExecutor} from '../hub/engine-executor.js'
import {createMachine} from '../hub/engine-machine.js'
import {doubles,sameShape} from './simulator/doubles.js'
import {createStore} from './simulator/store.js'

const {limits}=contract
const T0=1800000000000
const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', home='44444444-4444-4444-8444-444444444444',
  other='66666666-6666-4666-8666-666666666666'
const RUN='run_'+'a'.repeat(32), OP='op_'+'b'.repeat(32), CHAT='chat_'+'c'.repeat(32)
const GOAL='Synthetic goal: tidy the synthetic folder, then report.'
const CONTINUITY='Synthetic continuity of the chat.'
const CAPABILITY='synthetic-capability-of-this-run'
const tick=()=>new Promise(resolve=>setImmediate(resolve))

const route=(over={})=>({id:'route-a',provider:'codex',connection:'provider-connection',type:'cli',host:home,
  model:'synthetic-model',effort:null,holds:['machine-run'],permissions:['default','plan'],
  takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:'unpriced',cap:'bounded',bridge:false,
  relaysPrompts:true,reportedMode:null,revision:'r1',seenAt:T0,found:'yes',ready:'yes',allowed:'yes',available:'yes',
  reason:null,...over})

const owner=contract.requester({kind:'coordinator',id:home,account:{id:account,standing:'owner'},constellation,
  workspace,machine:home,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'}})
const agent=contract.requester({kind:'connection',id:'conn_synthetic',account:{id:account,standing:'owner'},
  constellation,workspace,machine:home,grant:1,origin:{connection:'conn_synthetic',grant:1},
  author:{kind:'connection',id:'conn_synthetic',label:'none'}})
const approver={kind:'coordinator',id:home,surface:'app',proofClass:'os-prompt',card:'hand_synthetic',
  digest:'sha256:synthetic',at:T0}

// One world: a real journal, the real executor behind the test's own link, and the stand-ins of the other parts.
async function world({requester=owner,routes=[route()],machine={},connectionState,answers={}}={}){
  let now=T0, ticks=0
  const hooks=[]
  const clock={now:()=>now,async sleep(ms,signal){
    if(++ticks>3000) throw new Error('the driver never ended')
    if(signal?.aborted) return tick()
    now+=ms
    for(const hook of hooks) await hook(ticks)
    await tick()
  }}
  const made=doubles({lib:{contract,identity,registry},answers})
  const facts={consented:true,installed:true,online:true,shared:false,hosts:true,class:'desktop',account,
    readable:true,...machine}
  made.set('catalogue.routes',()=>routes)
  made.set('catalogue.machine',()=>({hosts:facts.hosts,shared:facts.shared,class:facts.class,account:facts.account,
    online:facts.online}))
  made.set('catalogue.consented',()=>facts.consented)
  made.set('catalogue.installed',()=>({ok:facts.installed,reason:null}))
  made.set('isolation.mayRead',(view,from,item)=>item && facts.readable?true:'not_found')
  const chosen=({explicit,catalogue})=>{
    const found=explicit.route?catalogue.find(one=>one.id===explicit.route)
      :catalogue.find(one=>one.host===explicit.machine && one.provider===explicit.provider)
    return found?{ok:true,route:found,why:'synthetic'}:{ok:false,code:'unsupported',reason:'policy'}
  }
  made.set('routes.choose',chosen)
  made.set('access.stateOf',()=>connectionState?.()??{state:'active',code:null})
  const store=createStore({clock}), machineStore=createStore({clock})
  const journal=openJournal({store,clock,moves:contract.moves,versions:[1,0]})

  // The far end.
  const far={launches:0,starts:[],answers:[],stops:0,emit:null,sent:[],script:[],polls:0,drop:()=>false,confirms:true}
  const provider={consented:()=>true,installed:()=>({ok:true,reason:null}),revision:()=>'r1',
    modes:()=>['default','plan'],
    start(order,{emit,capability}){
      far.starts.push({order,capability})
      far.emit=emit
      return {stop(){ far.stops++; if(far.confirms) emit({type:'stopped'}) },answer(given){ far.answers.push(given) }}
    }}
  const executor=createExecutor({machine:home,store:machineStore,limits,provider,perform:async()=>{ throw new Error('no') },
    clock:{now:()=>now,sleep:()=>new Promise(()=>{})},authority:{epoch:()=>1}})
  const link={async send(to,message){
    far.sent.push({op:message.op,body:message.body,at:now,to,
      flushed:store.copy().open().entries.some(entry=>entry.type==='launch.intended')})
    if(message.op==='launch') far.launches++
    if(message.op==='poll'){
      const step=far.script[far.polls++]
      if(step) await step(far.emit)
      await tick()
    }
    const fate=far.drop(message)
    if(fate==='request') throw new Error('no_reply')
    // This world's machine does not know wait, so its executor holds no poll and the driver keeps its beat. The held
    // poll is tried in engine-machine-end.test.js.
    const given=message.op==='poll'?{...message,body:{...message.body,wait:0}}:message
    const reply=await executor.receive(structuredClone(given))
    await tick()
    if(fate) throw new Error('no_reply')
    return reply
  }}

  const parts=Object.fromEntries(['access','isolation','handoffs','cards','routes','bridge'].map(key=>[key,made.parts[key]]))
  const build=()=>createMachine({...parts,products:made.ports.products,link,catalogue:made.ports.catalogue,clock,
    newId:made.ports.newId,limits})
  const part=build()

  const ref=({kind,id,account:held,machine:at,grant,origin})=>({kind,id,account:held.id,machine:at,grant,origin})
  const head={epoch:1,workspace,account,requester:ref(requester)}
  const events=[]
  const write=(fn,flush=true)=>journal.transact(view=>{
    const given=fn(view)
    return {...given,entries:(given.entries??[]).map(entry=>({...head,run:RUN,step:0,operation:OP,...entry}))}
  },{flush})
  const input={machine:home,provider:'codex',goal:GOAL}
  await write(()=>({entries:[
    {type:'run.opened',step:null,chat:CHAT,turn:null,kind:'command',parent:null,contract:1,registry:'synthetic',
      asked:[0],deadline:null,automation:null,draftedBy:null},
    {type:'operation.reserved',action:'tasks.run',version:1,target:{kind:'machine',id:home,revision:null},
      digest:'digest-synthetic',input:'text_input',chat:null,origin:'client',keySha:'none',minted:false,
      separateFrom:null,deadline:null,base:null,commit:null,admission:{via:'app',connection:'none',grant:'none',epoch:1,
        registry:'synthetic',switches:null,standing:'owner',constellation,review:false,at:T0}},
    {type:'step.opened',index:0,action:'tasks.run',title:'Synthetic task',required:true,machine:home,provider:'codex',
      inputRevision:1}
  ],changes:[{table:'texts',id:'text_input',value:{id:'text_input',author:requester.author,
    text:identity.canonical(input),bytes:Buffer.byteLength(identity.canonical(input)),sha:identity.sha(input)}}]}))

  let ending=new AbortController(), closed=false
  const handle={id:RUN,requester,signal:ending.signal,view:()=>journal.view,
    async record(fn,{claim=false,flush=true}={}){
      const run=journal.view.run(RUN)
      if(closed) throw Object.assign(new Error('halted'),{state:'unavailable',code:'coordinator_offline'})
      if(!claim && (run.stop || run.paused))
        throw Object.assign(new Error('halted'),{state:run.stop?'stopped':'blocked',code:null})
      let value
      await write(view=>{ const given=fn(view); value=given.value; return given },flush)
      return value
    },
    event(type,value){ events.push({type,value}) }}

  const request=(over={})=>({run:RUN,step:0,operation:OP,launchId:'op_'+'d'.repeat(32),attempt:1,requester,
    rights:{providers:'all'},choice:{machine:home,provider:'codex',model:null,effort:null,mode:null},goal:GOAL,
    continuity:null,references:[],needsApprover:false,approver:null,...over})
  const prepare=over=>part.prepare(journal.view,request(over))
  const intend=async over=>{
    const prepared=prepare(over)
    assert.equal(prepared.ok,true,prepared.code)
    await write(()=>({entries:prepared.entries,changes:prepared.changes}))
    return prepared.launch
  }
  const step=()=>journal.view.steps(RUN)[0]
  const handoffs=()=>journal.view.run(RUN).handoffs.map(id=>journal.view.handoff(id))
  const entries=type=>journal.after(RUN,0).filter(entry=>entry.type===type)
  // What the engine writes when the owner presses.
  const press=(decision,choice=null)=>write(view=>{
    const [open]=view.waiting({run:RUN})
    const answered=made.parts.handoffs.answer(view,{handoff:open.id,digest:open.digest,decision,choice,text:null,
      requester:owner,channel:{via:'app',proof:'os-prompt'}})
    return {entries:[...answered.entries,{type:'state',of:0,from:'waiting',to:'running',reason:null}],
      changes:answered.changes}
  })
  const onWaiting=(decision,choice)=>{
    let pressed=false
    hooks.push(async()=>{
      if(pressed || !journal.view.waiting({run:RUN}).length) return
      pressed=true
      await press(decision,choice)
    })
  }
  const ask=(over={})=>emit=>emit({type:'prompt',prompt:'p1',text:'May I run the synthetic check?',
    choices:[],expires:T0+600000,...over})
  const report=(over={})=>emit=>emit({type:'report',text:'Synthetic report.',outcome:'reported',files:[],...over})
  return {made,facts,journal,store,machineStore,executor,far,link,clock,hooks,part,build,handle,request,prepare,intend,
    step,handoffs,entries,press,onWaiting,write,events,ask,report,
    endSignal:()=>ending.abort(),
    // After close() the signal has ended and every record is refused, one with claim too.
    close:()=>{ closed=true; ending.abort() },
    reopen:()=>{ closed=false; ending=new AbortController(); handle.signal=ending.signal },
    now:()=>now,advance:ms=>{ now+=ms },
    ops:()=>far.sent.map(message=>message.op)}
}

test('the real part has the shape of its stand-in (sameShape)',async()=>{
  const w=await world()
  assert.deepEqual(sameShape(w.part,'machine'),[])
})

test('the six launch checks answer in their order, each with its reason',async()=>{
  const w=await world({requester:agent,machine:{shared:true,consented:false,installed:false,readable:false,online:false}})
  const reference={kind:'note',id:'55555555-5555-4555-8555-555555555555',revision:1}
  let choice={route:'route-a',revision:'old',effort:null,mode:null}
  let approved=null
  const answer=()=>w.prepare({choice,approver:approved,needsApprover:true,references:[reference]})
  const order=[answer().code]
  approved=approver; order.push(answer().code)
  w.facts.shared=false; order.push(answer().code)
  w.facts.consented=true; order.push(answer().code)
  w.facts.installed=true; order.push(answer().code)
  choice={...choice,revision:'r1'}; order.push(answer().code)
  w.facts.readable=true; order.push(answer().code)
  w.facts.online=true
  assert.deepEqual(order,['needs_person','unsupported','target_not_granted','unsupported','stale_revision','not_found',
    'machine_offline'])
  assert.equal(answer().ok,true)
  for(const over of [{hosts:false},{class:'phone'},{account:other}]){
    Object.assign(w.facts,{hosts:true,class:'desktop',account},over)
    assert.equal(answer().code,'unsupported')
  }
  assert.equal(w.far.sent.length,0)
})

test('a launch that is settled closes its own capability',async()=>{
  const w=await world({routes:[route({bridge:true})]})
  w.made.set('bridge.open',()=>({capability:CAPABILITY}))
  const launch=await w.intend()
  w.far.script=[w.report()]
  await w.part.dispatch(w.handle,launch)
  assert.equal(w.made.calls('bridge.open')[0][0].launch,launch.operation)
  assert.deepEqual(w.made.calls('bridge.close'),[[{launch:launch.operation},'settled']])
})

test('the handoff is flushed before the launch',async()=>{
  const w=await world()
  const prepared=w.prepare()
  await assert.rejects(w.part.dispatch(w.handle,prepared.launch))
  assert.equal(w.far.sent.length,0)
  const launch=await w.intend()
  w.far.script=[w.report()]
  await w.part.dispatch(w.handle,launch)
  assert.equal(w.far.sent[0].op,'launch')
  assert.equal(w.far.sent[0].flushed,true)
})

test('the whole goal and the continuity go once, and no model call surrounds the run',async()=>{
  const w=await world()
  const launch=await w.intend({continuity:CONTINUITY,references:[{kind:'note',id:'55555555-5555-4555-8555-555555555555'}]})
  w.far.script=[w.report()]
  await w.part.dispatch(w.handle,launch)
  assert.equal(w.far.starts.length,1)
  const {order}=w.far.starts[0]
  assert.equal(order.goal,GOAL)
  assert.equal(order.continuity,CONTINUITY)
  assert.equal(order.inputs[0].text,'A synthetic line.')
  const [intended]=w.entries('launch.intended')
  assert.equal(w.journal.view.text(intended.launch.goal).text,GOAL)
  assert.equal(JSON.stringify(intended).includes(GOAL),false)
  assert.deepEqual(w.made.calls('models.call'),[])
})

test('a mode the provider cannot honour stops before the launch',async()=>{
  const w=await world()
  const refused=w.prepare({choice:{machine:home,provider:'codex',model:null,effort:null,mode:'yolo'}})
  assert.deepEqual([refused.ok,refused.code],[false,'unsupported'])
  assert.equal(w.far.launches,0)
})

test('a task that names no mode runs in the default one',async()=>{
  const w=await world()
  const launch=w.prepare().launch
  assert.deepEqual([launch.mode,launch.permission],['default','default'])
  assert.equal(launch.budget.hold,'soft')
  assert.equal(launch.deadline,T0+limits.dispatch.wallMs)
})

test('the environment holds no Luma secret, the run\'s own capability included',async()=>{
  const w=await world({routes:[route({bridge:true})]})
  w.made.set('bridge.open',()=>({capability:CAPABILITY}))
  const launch=await w.intend()
  w.far.script=[w.report()]
  await w.part.dispatch(w.handle,launch)
  const [{order,capability}]=w.far.starts
  assert.equal(capability,CAPABILITY)
  // The fields of LAUNCH are closed, so no key or token of Luma's can ride beside them.
  assert.deepEqual(Object.keys(order).sort(),('v operation run step machine provider connection action version target '+
    'digest requester actor workspace goal continuity inputs model effort mode permission routeRevision budget epoch '+
    'deadline lostContactMs needsApprover approver bridge resultTo').split(' ').sort())
  for(const held of [JSON.stringify(order),w.store.bytes().toString(),w.machineStore.bytes().toString()]){
    assert.equal(held.includes(CAPABILITY),false)
  }
})

test('the run\'s environment names a descriptor or a file, never both, and never holds the capability',async()=>{
  const w=await world({routes:[route({bridge:true})]})
  w.made.set('bridge.open',()=>({capability:CAPABILITY}))
  const launch=await w.intend()
  assert.equal(launch.bridge,'fd')
  w.far.script=[w.report()]
  await w.part.dispatch(w.handle,launch)
  assert.equal(w.far.starts[0].order.bridge,'fd')
  assert.equal(JSON.stringify(w.far.starts[0].order).includes(CAPABILITY),false)
  assert.equal(w.made.calls('bridge.open').length,1)
})

test('a prompt goes to the owner and is never answered by Luma',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask()]
  w.far.script[4]=w.report()
  let seen
  w.hooks.push(()=>{ if(w.far.polls===3) seen={handoffs:w.handoffs(),answers:w.far.answers.length,step:w.step().state} })
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(seen.handoffs.length,1)
  assert.deepEqual([seen.handoffs[0].class,seen.handoffs[0].answerers,seen.handoffs[0].prompt],['provider-prompt','owner','p1'])
  assert.equal(seen.answers,0)
  assert.equal(seen.step,'waiting')
  assert.equal(w.ops().includes('answer'),false)
  assert.equal(end.state,'reported')
})

test('a prompt moves its step to waiting and back, whoever closes it',async()=>{
  const moves=w=>w.entries('state').map(entry=>entry.from+'>'+entry.to)
  // The owner's answer: the press moves it back.
  const pressed=await world()
  let launch=await pressed.intend()
  pressed.far.script=[pressed.ask()]
  pressed.far.script[5]=pressed.report()
  pressed.onWaiting('approve')
  await pressed.part.dispatch(pressed.handle,launch)
  assert.deepEqual(moves(pressed),['running>waiting','waiting>running'])
  assert.deepEqual(pressed.far.answers.map(given=>[given.decision,given.expired]),[['approve',false]])
  // Nobody answers, or the provider ends first: the driver moves it back.
  const ended=await world()
  launch=await ended.intend()
  ended.far.script=[ended.ask()]
  ended.far.script[3]=ended.report()
  const end=await ended.part.dispatch(ended.handle,launch)
  assert.deepEqual(moves(ended),['running>waiting','waiting>running'])
  assert.equal(ended.handoffs()[0].state,'withdrawn')
  assert.equal(end.state,'reported')
})

test('a denial ends the run and blocks the step',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask()]
  w.onWaiting('decline')
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['blocked','declined'])
  assert.deepEqual(w.far.answers.map(given=>[given.decision,given.expired]),[['decline',false]])
  assert.equal(w.far.stops,1)
  assert.equal(w.entries('launch.settled')[0].receipt.outcome,'stopped')
})

test('an expired prompt is a denial and only the owner\'s continue starts a new attempt',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask({expires:T0+5000})]
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['blocked','expired'])
  assert.deepEqual(w.far.answers.map(given=>[given.decision,given.expired]),[['decline',true]])
  assert.equal(w.handoffs()[0].state,'expired')
  assert.equal(w.far.stops,1)
  assert.equal(w.far.launches,1)
  assert.equal(w.entries('launch.intended').length,1)
})

test('a report that arrives after a stop the machine did not hear changes nothing that is shown',async()=>{
  const w=await world()
  w.far.drop=message=>message.op==='stop' && 'request'
  w.hooks.push(async()=>{
    if(w.far.polls===1 && !w.journal.view.run(RUN).stop)
      await w.write(()=>({entries:[{type:'stop.asked',step:null,by:{kind:'coordinator',id:home,account,machine:home,
        grant:'none',origin:'none'}}]}))
  })
  w.far.script[3]=w.report()
  const launch=await w.intend()
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(w.far.stops,0,'the machine never heard the stop')
  assert.equal(end.state,'stopped')
  const [{receipt,report}]=w.entries('launch.settled')
  assert.deepEqual([receipt.outcome,receipt.proof,receipt.evidence],['stopped','dispatched',null])
  assert.ok(report,'the report is kept as the claim of the provider')
  const shown=JSON.stringify(contract.resultOf(w.journal.view,OP))
  assert.doesNotMatch(shown,/Synthetic report/)
  assert.ok(!shown.includes(report))
})

test('a stop stays unknown until it is confirmed',async()=>{
  const stopping=w=>{ w.hooks.push(async()=>{
    if(w.far.polls===1 && !w.journal.view.run(RUN).stop)
      await w.write(()=>({entries:[{type:'stop.asked',step:null,by:{kind:'coordinator',id:home,account,machine:home,
        grant:'none',origin:'none'}}]}))
  }) }
  const silent=await world()
  silent.far.confirms=false
  let launch=await silent.intend()
  stopping(silent)
  let end=await silent.part.dispatch(silent.handle,launch)
  assert.deepEqual([end.state,end.code],['unknown','unknown_outcome'])
  assert.equal(silent.entries('stop.confirmed').length,0)
  assert.ok(silent.ops().filter(op=>op==='stop').length>1)
  assert.equal(silent.far.stops,1)
  const confirmed=await world()
  launch=await confirmed.intend()
  stopping(confirmed)
  end=await confirmed.part.dispatch(confirmed.handle,launch)
  assert.equal(end.state,'stopped')
  assert.equal(confirmed.entries('stop.confirmed').length,1)
  assert.equal(confirmed.far.launches,1)
  assert.deepEqual(await confirmed.part.stop(confirmed.handle,OP),{state:'stopped'})
})

test('a pause of the connection stops its provider before the step is blocked',async()=>{
  let paused=false
  const w=await world({requester:agent,connectionState:()=>paused?{state:'paused',code:'paused'}:{state:'active',code:null}})
  const launch=await w.intend({needsApprover:true,approver})
  w.far.script=[undefined,()=>{ paused=true }]
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['blocked','paused'])
  assert.equal(w.far.stops,1)
  assert.equal(w.entries('launch.settled').length,1)
})

test('lost contact stops the run at its deadline',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.drop=message=>message.op!=='launch' && 'request'
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['unknown','unknown_outcome'])
  const stop=w.far.sent.find(message=>message.op==='stop')
  assert.ok(stop.at>=launch.deadline)
  assert.ok(w.far.sent.filter(message=>message.op==='stop').every(message=>message.at>=launch.deadline))
  assert.equal(w.far.answers.length,0)
  assert.equal(w.far.launches,1)
})

test('a kept report settles as reported, and none stays unknown',async()=>{
  // The launch reply is lost and the run has ended when it is looked up, so the kept copy answers.
  const kept=await world()
  let launch=await kept.intend()
  kept.far.drop=message=>message.op==='launch' && 'reply'
  const original=kept.link.send
  kept.link.send=async(to,message)=>{
    if(message.op==='lookup') await kept.report()(kept.far.emit)
    return original(to,message)
  }
  let end=await kept.build().dispatch(kept.handle,launch)
  assert.equal(end.state,'reported')
  assert.equal(kept.journal.view.text(end.reply).text,'Synthetic report.')
  assert.equal(kept.entries('launch.settled')[0].receipt.proof,'reported_by_provider')
  const none=await world()
  launch=await none.intend()
  const send=none.link.send
  none.link.send=async(to,message)=>{
    if(message.op==='poll') return {ok:true,state:'ended',events:[]}
    if(message.op==='lookup') return {ok:true,found:'reserved',value:null}
    return send(to,message)
  }
  end=await none.build().dispatch(none.handle,launch)
  assert.deepEqual([end.state,end.code],['unknown','unknown_outcome'])
  assert.equal(none.entries('launch.settled').length,0)
  assert.equal(none.far.launches,1)
})

test('a run that ended without a report is looked up and never launched again',async()=>{
  const w=await world()
  const launch=await w.intend()
  const send=w.link.send, seen=[]
  w.link.send=async(to,message)=>{
    seen.push(message.op)
    if(message.op==='poll') return {ok:true,state:'ended',events:[]}
    if(message.op==='lookup') return {ok:true,found:'report',value:{text:'Synthetic report.',outcome:'reported',files:[],
      usage:{input:3,output:4,cached:1,source:'provider'},at:T0}}
    return send(to,message)
  }
  const end=await w.build().dispatch(w.handle,launch)
  assert.equal(end.state,'reported')
  assert.deepEqual(seen,['launch','poll','lookup','acknowledge'])
  assert.deepEqual(w.entries('launch.settled')[0].usage,
    {input:3,cacheRead:1,cacheWrite:'unknown',output:4,reasoning:'unknown',source:'provider'})
})

test('a launch that never arrived is withdrawn, blocks the step and starts again only by the owner',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.drop=message=>message.op==='launch' && 'request'
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['blocked','machine_offline'])
  assert.deepEqual(w.ops(),['launch','lookup','withdraw'])
  assert.equal(w.entries('withdrawn')[0].launch,launch.operation)
  assert.equal(w.far.starts.length,0)
  // A late copy is refused by the machine.
  assert.deepEqual(await w.executor.launch({launch,capability:null}),{ok:false,code:'expired'})
})

test('the output is acknowledged only after the report was flushed',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.report()]
  let flushed
  const send=w.link.send
  w.link.send=async(to,message)=>{
    if(message.op==='acknowledge') flushed=w.store.copy().open().entries.some(entry=>entry.type==='launch.settled')
    return send(to,message)
  }
  await w.build().dispatch(w.handle,launch)
  assert.equal(flushed,true)
  assert.equal(w.ops().filter(op=>op==='acknowledge').length,1)
})

test('a report that the store did not take is written once more, and only then is the run unknown',async()=>{
  for(const [losses,state,settled] of [[1,'reported',1],[2,'not_stored',0]]){
    const w=await world()
    const launch=await w.intend()
    w.far.script=[w.report()]
    const append=w.store.append
    let lost=0
    w.store.append=batch=>{
      if(lost<losses && batch.entries.some(entry=>entry.type==='launch.settled')){
        lost++
        w.store.fault({at:1,when:'before'})
      }
      return append(batch)
    }
    const end=await w.build().dispatch(w.handle,launch).catch(error=>({state:error.message}))
    assert.equal(end.state,state,'losses '+losses)
    assert.equal(w.entries('launch.settled').length,settled,'losses '+losses)
    // The machine keeps its copy until the report is stored.
    assert.equal(w.ops().filter(op=>op==='acknowledge').length,settled,'losses '+losses)
    assert.equal(w.far.launches,1)
  }
})

test('a restart raises no prompt twice',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask()]
  // The first driver dies with the prompt open.
  w.hooks.push(()=>{ if(w.far.polls===2) throw new Error('crash') })
  await assert.rejects(w.part.dispatch(w.handle,launch),/crash/)
  w.hooks.length=0
  await w.press('approve')
  w.far.script[4]=w.report()
  const end=await w.build().follow(w.handle,w.journal.view.launch(launch.operation).launch,0)
  assert.equal(end.state,'reported')
  assert.equal(w.handoffs().length,1)
  assert.deepEqual(w.far.answers.map(given=>given.decision),['approve'])
  assert.equal(w.entries('launch.settled').length,1)
})

test('after a restart a run that a machine still has is followed and not launched',async()=>{
  const w=await world()
  const launch=await w.intend()
  await w.executor.launch({launch,capability:null})
  w.far.script=[w.report()]
  const end=await w.part.follow(w.handle,w.journal.view.launch(launch.operation).launch,0)
  assert.equal(end.state,'reported')
  assert.equal(w.ops().includes('launch'),false)
  assert.equal(w.far.starts.length,1)
})

test('a lost launch reply is looked up and never sent again',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.drop=message=>message.op==='launch' && 'reply'
  w.far.script=[w.report()]
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(end.state,'reported')
  assert.deepEqual(w.ops().slice(0,3),['launch','lookup','poll'])
  assert.equal(w.far.launches,1)
  assert.equal(w.far.starts.length,1)
})

test('a machine that cannot be reached answers machine_offline and starts nothing',async()=>{
  const w=await world({machine:{online:false}})
  assert.equal(w.prepare().code,'machine_offline')
  assert.equal(w.far.sent.length,0)
  assert.equal(w.far.starts.length,0)
})

test('a route without a bridge completes the request with Luma\'s own step',async()=>{
  const w=await world()
  const launch=await w.intend()
  assert.equal(launch.bridge,'none')
  w.far.script=[w.report()]
  const end=await w.part.dispatch(w.handle,launch)
  // The driver ends as reported, so the engine can run the named action as a step of the same run.
  assert.equal(end.state,'reported')
  assert.deepEqual(w.made.calls('bridge.open'),[])
  assert.equal(w.far.starts[0].capability,null)
})

test('a missing capability never moves to another executor',async()=>{
  const w=await world({routes:[route({permissions:['default']}),route({id:'route-b',provider:'claude',host:other})]})
  const refused=w.prepare({choice:{machine:home,provider:'codex',model:null,effort:null,mode:'plan'}})
  assert.deepEqual([refused.ok,refused.code],[false,'unsupported'])
  assert.equal(w.far.sent.length,0)
})

test('an approval is not relayed once the connection is paused',async()=>{
  let paused=false
  const w=await world({requester:agent,connectionState:()=>paused?{state:'paused',code:'paused'}:{state:'active',code:null}})
  const launch=await w.intend({needsApprover:true,approver})
  w.far.script=[w.ask()]
  w.far.confirms=false
  w.far.script[4]=emit=>emit({type:'stopped'})
  w.hooks.push(async()=>{
    if(paused || !w.journal.view.waiting({run:RUN}).length) return
    await w.press('approve')
    paused=true
  })
  const end=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([end.state,end.code],['blocked','paused'])
  assert.deepEqual(w.far.answers,[])
})

test('a stop whose signal has ended is still repeated no faster than the poll',async()=>{
  const w=await world()
  w.far.confirms=false
  const launch=await w.intend()
  w.far.script[6]=emit=>emit({type:'stopped'})
  w.hooks.push(async()=>{
    if(w.far.polls!==1 || w.journal.view.run(RUN).stop) return
    await w.write(()=>({entries:[{type:'stop.asked',step:null,by:{kind:'coordinator',id:home,account,machine:home,
      grant:'none',origin:'none'}}]}))
    w.endSignal()
  })
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(end.state,'stopped')
  const stops=w.far.sent.filter(message=>message.op==='stop').map(message=>message.at)
  assert.equal(stops.length,6)
  assert.ok(stops.every((at,n)=>!n || at-stops[n-1]>=limits.pollMs),String(stops))
})

test('a prompt is past its time only after it, never at that moment itself',async()=>{
  const w=await world()
  const launch=await w.intend()
  const expires=w.now()+5000
  w.far.script=[w.ask({expires})]
  const seen=[]
  w.hooks.push(()=>{ const [card]=w.handoffs(); if(card && w.now()===expires) seen.push(card.state) })
  await w.part.dispatch(w.handle,launch)
  assert.ok(seen.length,'the driver was looked at at that moment')
  assert.equal(w.entries('handoff.closed')[0].at>expires,true)
  assert.equal(w.handoffs()[0].state,'expired')
})

test('a prompt that expired before a restart still blocks a run that has ended since',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask({expires:T0+3000})]
  // The first driver dies right after it sent the decline.
  w.hooks.push(()=>{ if(w.far.answers.length) throw new Error('crash') })
  await assert.rejects(w.part.dispatch(w.handle,launch),/crash/)
  assert.equal(w.handoffs()[0].state,'expired')
  w.hooks.length=0
  await w.report()(w.far.emit)
  const end=await w.build().follow(w.handle,w.journal.view.launch(launch.operation).launch,0)
  assert.deepEqual([end.state,end.code],['blocked','expired'])
  assert.equal(w.entries('launch.settled')[0].receipt.outcome,'stopped')
})

test('a prompt that was open at close() can still be answered after the restart',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[w.ask()]
  w.hooks.push(()=>{ if(w.far.polls===2) w.close() })
  const closing=await w.part.dispatch(w.handle,launch)
  assert.deepEqual([closing.state,closing.code],['unavailable','coordinator_offline'])
  assert.equal(w.handoffs()[0].state,'open')
  assert.deepEqual([w.ops().includes('stop'),w.ops().includes('answer')],[false,false])
  w.hooks.length=0
  w.reopen()
  await w.press('approve')
  w.far.script[w.far.polls+2]=w.report()
  const end=await w.build().follow(w.handle,w.journal.view.launch(launch.operation).launch,0)
  assert.equal(end.state,'reported')
  assert.deepEqual(w.far.answers.map(given=>given.decision),['approve'])
})

test('a prompt that comes while the engine closes is neither raised nor declined',async()=>{
  const w=await world()
  const launch=await w.intend()
  w.far.script=[emit=>{ w.close(); return w.ask()(emit) }]
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(end.state,'unavailable')
  assert.deepEqual([w.handoffs().length,w.ops().includes('stop'),w.ops().includes('answer')],[0,false,false])
})

// A simulated clock stands still, so an earlier handoff can share the launch's millisecond. seq tells them apart.
test('a handoff raised before the launch is not taken for its prompt, also in the same millisecond',async()=>{
  const w=await world()
  await w.write(view=>{
    const raised=w.made.parts.handoffs.raise(view,{run:RUN,step:0,operation:OP,class:'provider-prompt',reason:null,
      target:{kind:'machine',id:home,revision:null},card:{},digest:'sha256:earlier',pinned:[],decline:null,prompt:'p1',
      expires:T0+600000,control:'press',private:false,answerers:'owner',candidates:[]})
    const withdrawn={type:'handoff.closed',handoff:raised.handoff,how:'withdrawn'}
    return {entries:[...raised.entries,withdrawn],changes:raised.changes}
  })
  const launch=await w.intend()
  assert.equal(w.journal.view.launch(launch.operation).at,w.handoffs()[0].at)
  w.far.script=[w.ask()]
  w.far.script[4]=w.report()
  w.onWaiting('approve')
  await w.part.dispatch(w.handle,launch)
  assert.equal(w.handoffs().length,2)
  assert.deepEqual(w.far.answers.map(given=>given.decision),['approve'])
})

const askStop=w=>w.write(()=>({entries:[{type:'stop.asked',step:null,by:{kind:'coordinator',id:home,account,
  machine:home,grant:'none',origin:'none'}}]}))

test('after close() no message goes to a machine, also where a stop or a hold of the connection stands',async()=>{
  for(const why of ['stop','pause']){
    let paused=false
    const w=await world({requester:agent,
      connectionState:()=>paused?{state:'paused',code:'paused'}:{state:'active',code:null}})
    w.far.confirms=false
    const launch=await w.intend({needsApprover:true,approver})
    let sent
    w.hooks.push(async()=>{
      if(w.far.polls===1){
        if(why==='pause') paused=true
        else await askStop(w)
        w.endSignal()
      }
      if(w.far.polls===3 && sent===undefined){ sent=w.far.sent.length; w.close() }
    })
    const end=await w.part.dispatch(w.handle,launch)
    assert.deepEqual([end.state,end.code],['unavailable','coordinator_offline'],why)
    assert.ok(w.ops().includes('stop'),why)
    assert.equal(w.far.sent.length,sent,why)
  }
})

test('a launch whose reply is lost at close() is neither looked up nor withdrawn',async()=>{
  // Closed while the launch is on its way, and closed while the lookup is.
  for(const [during,expected] of [['launch',['launch']],['lookup',['launch','lookup']]]){
    const w=await world()
    const launch=await w.intend()
    w.far.drop=message=>{
      if(message.op===during) w.close()
      return message.op==='launch' && 'request'
    }
    const end=await w.part.dispatch(w.handle,launch)
    assert.equal(end.state,'unavailable')
    assert.deepEqual(w.ops(),expected)
    assert.equal(w.entries('withdrawn').length,0)
  }
})

test('a record that close() refuses ends the driver and does not throw',async()=>{
  const w=await world()
  const launch=await w.intend()
  // The launch never arrived, and close() falls while the withdrawal is on its way.
  w.far.drop=message=>{
    if(message.op==='withdraw') w.close()
    return message.op==='launch' && 'request'
  }
  const end=await w.part.dispatch(w.handle,launch)
  assert.equal(end.state,'unavailable')
  assert.equal(w.entries('withdrawn').length,0)
})

test('launch.intended has the price of the chosen route or \'unpriced\', and the LAUNCH that goes to the machine has the bytes of before',async()=>{
  const price={currency:'USD',source:'synthetic-list',at:T0,input:3000000,cacheRead:null,cacheWrite:null,
    output:15000000}
  const run=async over=>{
    const w=await world({routes:[route(over)]})
    const launch=await w.intend()
    const [entry]=w.entries('launch.intended')
    w.far.script=[w.report()]
    await w.part.dispatch(w.handle,launch)
    const sent=w.far.sent.find(message=>message.op==='launch')
    return {entry,launch,sent:identity.canonical(sent.body.launch)}
  }
  const priced=await run({price}), unpriced=await run({price:'unpriced'}), unsaid=await run({price:undefined})
  assert.deepEqual(priced.entry.price,price)
  assert.equal(unpriced.entry.price,'unpriced')
  assert.equal(unsaid.entry.price,'unpriced')
  assert.equal(priced.sent,unpriced.sent)
  assert.equal('price' in priced.launch,false)
})
