import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {inspect} from 'node:util'
import {createBridge} from '../hub/engine-bridge.js'
import {bridgeOf,moves,requester,resultOf} from '../hub/engine-contract.js'
import {operationId} from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {createOperations} from '../hub/engine-operations.js'
import {sameShape} from './simulator/doubles.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {createStore} from './simulator/store.js'
import {answered,createWorld} from './simulator/world.js'

const clock={now:()=>1800000000000,sleep:async()=>{}}
const bridgeUnderTest=()=>createBridge({random:randomBytes,clock})
const peer={pid:41,path:'/synthetic/provider'}
const stranger={pid:42,path:'/synthetic/provider'}
const refused={ok:false,code:'not_connected',at:null,entries:[]}
const reaches=(run,launch='op_'+run)=>({ok:true,run,launch})

test('the capability works for its first peer only and ends with the run',()=>{
  const bridge=bridgeUnderTest()
  const {capability}=bridge.open({run:'run_a',launch:'op_run_a',epoch:1,connection:null})
  const other=bridge.open({run:'run_b',launch:'op_run_b',epoch:1,connection:null}).capability
  assert.equal(Buffer.from(capability,'base64url').length,32)
  assert.notEqual(capability,other)
  // A peer that cannot be placed is nobody: it is refused and binds nothing.
  assert.deepEqual(bridge.find(capability,null),refused)
  assert.deepEqual(bridge.find(capability,peer),reaches('run_a'))
  assert.deepEqual(bridge.find(capability,{...peer}),reaches('run_a'))
  assert.deepEqual(bridge.find(capability,stranger),refused)
  assert.deepEqual(bridge.find(capability,{pid:peer.pid,path:'/synthetic/other'}),refused)
  assert.deepEqual(bridge.find(capability,null),refused)
  assert.deepEqual(bridge.find(capability,peer),reaches('run_a'))
  assert.deepEqual(bridge.find('x'.repeat(43),peer),refused)

  assert.deepEqual(bridge.close({run:'run_a'},'ended'),['run_a'])
  assert.deepEqual(bridge.find(capability,peer),refused)
  assert.deepEqual(bridge.close({run:'run_a'},'ended'),[])
  assert.deepEqual(bridge.find(other,peer),reaches('run_b'))
})

test('the bridge closes with its run, its connection\'s pause and a new epoch',()=>{
  const bridge=bridgeUnderTest()
  const open=(run,epoch,connection)=>bridge.open({run,launch:'op_'+run,epoch,connection}).capability
  const ended=open('run_ended',1,null), stopped=open('run_stopped',1,'conn_b')
  const paused=open('run_paused',1,'conn_a'), unused=open('run_unused',1,'conn_a')
  const old=open('run_old',1,null), current=open('run_new',2,null)
  for(const [capability,run] of [[ended,'run_ended'],[stopped,'run_stopped'],[paused,'run_paused']])
    assert.deepEqual(bridge.find(capability,peer),reaches(run))

  assert.deepEqual(bridge.close({run:'run_ended'},'ended'),['run_ended'])
  assert.deepEqual(bridge.find(ended,peer),refused)

  assert.deepEqual(bridge.close({run:'run_stopped'},'stopped'),['run_stopped'])
  assert.deepEqual(bridge.find(stopped,peer),refused)

  assert.deepEqual(bridge.close({connection:'conn_a'},'paused'),['run_paused','run_unused'])
  assert.deepEqual(bridge.find(paused,peer),refused)
  assert.deepEqual(bridge.find(unused,peer),refused)
  assert.deepEqual(bridge.find(old,peer),reaches('run_old'))

  assert.deepEqual(bridge.close({epoch:2},'epoch'),['run_old'])
  assert.deepEqual(bridge.find(old,peer),refused)
  assert.deepEqual(bridge.find(current,peer),reaches('run_new'))
})

test('a capability closes with its own launch, and that of another open launch goes on',()=>{
  const bridge=bridgeUnderTest()
  const open=launch=>bridge.open({run:'run_a',launch,epoch:1,connection:null}).capability
  const first=open('op_first'), second=open('op_second')
  assert.deepEqual(bridge.find(first,peer),reaches('run_a','op_first'))
  assert.deepEqual(bridge.find(second,stranger),reaches('run_a','op_second'))
  assert.deepEqual(bridge.close({launch:'op_first'},'settled'),['run_a'])
  assert.deepEqual(bridge.find(first,peer),refused)
  assert.deepEqual(bridge.find(second,stranger),reaches('run_a','op_second'))
  assert.deepEqual(bridge.close({launch:'op_first'},'settled'),[])
})

test('the capability stands in no entry, log or result',t=>{
  const written=[]
  for(const stream of [process.stdout,process.stderr]) t.mock.method(stream,'write',chunk=>{ written.push(String(chunk)); return true })
  for(const name of ['log','info','warn','error','debug','trace'])
    t.mock.method(console,name,(...args)=>{ written.push(inspect(args)) })

  const bridge=bridgeUnderTest()
  const opened=bridge.open({run:'run_a',launch:'op_run_a',epoch:1,connection:'conn_a'})
  const {capability}=opened
  const answers=[bridge.find(capability,peer),bridge.find(capability,stranger),
    bridge.close({connection:'conn_a'},'paused'),bridge.find(capability,peer)]
  const shown=[inspect(answers,{depth:9}),inspect(bridge,{showHidden:true,depth:9}),...written]
  t.mock.restoreAll()

  assert.deepEqual(Object.keys(opened),['capability'])
  for(const text of shown) assert.ok(!text.includes(capability))
})

test('two bridge calls meant apart stay two, and a repeat returns the receipt',async()=>{
  const secret=Buffer.alloc(32,7)
  const account='11111111-1111-4111-8111-111111111111', machine='44444444-4444-4444-8444-444444444444'
  const workspace='33333333-3333-4333-8333-333333333333'
  const connection={connection:'conn_a',grant:2}
  const parent=requester({kind:'connection',id:'conn_a',account:{id:account,standing:'owner'},
    constellation:'22222222-2222-4222-8222-222222222222',workspace,machine,grant:2,origin:connection,
    author:{kind:'connection',id:'conn_a',label:'none'}})
  const ref={kind:'run',id:'run_1',account,machine,grant:2,origin:connection}
  const admission={via:'bridge',connection:'conn_a',grant:2,epoch:1,registry:1,switches:null,standing:'owner',
    constellation:parent.constellation,review:false,at:clock.now()}
  const action={id:'notes.draft.change',version:1,retry:'keyed'}
  const target={kind:'note',id:'note_1',revision:1}, input={note:'note_1',content:'A synthetic line.'}
  const launchId=operationId(secret,['launch','run_1',0,1])
  const operations=createOperations({clock,secret,limits:{keyDays:30}})

  const journal=openJournal({store:createStore({clock}),clock,moves,versions:[1,0]})
  const head=(step,operation,entry)=>({epoch:1,workspace,account,requester:ref,run:'run_1',step,operation,...entry})
  const write=(entries,changes=[])=>journal.transact(()=>({entries,changes,value:null}),{flush:true})
  await write([head(null,launchId,{type:'run.opened',chat:'chat_1',turn:'turn_1',kind:'command',parent:null,
    contract:1,registry:1,asked:[0],deadline:null,automation:null,draftedBy:null})])

  const bridge=bridgeUnderTest()
  const {capability}=bridge.open({run:'run_1',launch:launchId,epoch:1,connection:'conn_a'})
  // One call over the bridge: the run comes from the capability and the key from the provider.
  const call=(key,separateFrom=null)=>{
    const {run}=bridge.find(capability,peer)
    const who=bridgeOf(parent,run,'synthetic')
    const origin=['bridge',run,launchId,key]
    const made=operations.identify({requester:who,action,input,target,key,origin})
    const asked={...made,action,version:1,chat:null}
    return {who,origin,made,separateFrom,
      repeat:operations.repeatOf(journal.view,asked),
      conflict:operations.conflictOf(journal.view,{requester:who,operation:made.operation,digest:made.digest,
        origin:'bridge',separateFrom,decline:null})}
  }
  const take=async({who,origin,made,separateFrom},step,receiptId)=>{
    const {operation,digest,keySha}=made
    const reserved=operations.reserve(journal.view,{operation,action,version:1,target,digest,input,chat:null,origin,
      keySha,minted:false,separateFrom,deadline:null,base:null,admission,requester:who,run:'run_1',commit:null})
    await write([...reserved.entries.map(entry=>head(step,operation,entry)),
      head(step,operation,{type:'step.opened',index:step,action:action.id,title:'Draft a change',required:true,
        machine,provider:null,inputRevision:null})],reserved.changes)
    await write([head(step,operation,{type:'effect.intended',receiptId,digest,target,draft:null,
      executor:{kind:'coordinator',machine},deadline:clock.now()+1000,approver:null})])
    await write([head(step,operation,{type:'effect.settled',receipt:{v:1,id:receiptId,operation,action:action.id,
      version:1,target,digest,run:'run_1',step,epoch:1,executor:{kind:'coordinator',machine},attempt:1,
      outcome:'done',proof:'read_back',revision:2,evidence:{kind:'revision',ref:'note_1',sha:'s'},approver:null,
      requester:ref,at:clock.now()}}),
    head(step,operation,{type:'state',of:step,from:'running',to:'done',reason:null})])
  }

  const first=call('a'.repeat(22))
  assert.deepEqual(first.repeat,{ok:true,repeat:null})
  await take(first,1,'rcpt_1')

  // The same words under a new key are a second intent only when the provider says so.
  const unnamed=call('b'.repeat(22))
  assert.notEqual(unnamed.made.operation,first.made.operation)
  assert.deepEqual(unnamed.conflict,{ok:false,code:'possible_repeat',operation:first.made.operation})
  const second=call('b'.repeat(22),first.made.operation)
  assert.deepEqual(second.repeat,{ok:true,repeat:null})
  assert.deepEqual(second.conflict,{ok:true})
  await take(second,2,'rcpt_2')

  const again=call('a'.repeat(22))
  assert.deepEqual(again.repeat,{ok:true,repeat:first.made.operation,at:journal.view.operation(first.made.operation).at,settled:true})
  assert.equal(resultOf(journal.view,again.repeat.repeat).ids.receipt,'rcpt_1')
  assert.equal(resultOf(journal.view,second.made.operation).ids.receipt,'rcpt_2')
  assert.deepEqual(journal.view.receipts('run_1').map(receipt=>receipt.id),['rcpt_1','rcpt_2'])
  await journal.close()
})

// Contract M, BRIDGE: the capability is made for one launch. A workflow of two provider steps, over the real parts.
test('a capability ends with its launch, while the next one runs, and none stands after a restart',async()=>{
  const built=structuredClone(forEngine('machine-run-bridge-draft','app'))
  const flow=forEngine('machine-run-workflow','app')
  built.request=flow.request
  built.machines=structuredClone(flow.machines)
  const call={type:'tool',afterMs:200,tool:'luma_status',input:{}}
  const report=text=>({type:'report',afterMs:400,text,outcome:'reported',files:[]})
  const scripts=[[call,report('one')],[call,{type:'progress',afterMs:90000,text:'Still going.'},call,report('two')]]
  built.provider=scripts.map((events,at)=>({...built.provider[0],for:{...built.provider[0].for,nth:at+1},events,
    keeps:true,outcome:'reported'}))
  built.faults=[]
  const world=await createWorld({fixture:built})
  const channel={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:'none',handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const caller={channel,requester:world.stamp(channel).requester,signal:new AbortController().signal}

  // Each launch calls once, from its own process. The channel is kept as the process would keep it.
  const channels=[], seen=[], inner=world.parts.toolCall
  world.parts.toolCall=async made=>{
    if(made.channel?.via==='bridge'){
      channels.push(made.channel)
      seen.push({own:world.stamp(made.channel),first:world.stamp(channels[0])})
    }
    return inner(made)
  }
  const held=reply=>answered(world.clock,reply)
  const started=await held(world.contract.start({...caller,input:{action:built.request.action,input:built.request.input,
    key:'6b8f0d3c-1111-4222-8333-000000000009',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:false,tell:'client'}}))
  const {view}=world.parts.journal
  let betweenSteps=null
  for(let turn=0;turn<600 && channels.length<2;turn++){
    await new Promise(resolve=>setImmediate(resolve))
    await world.clock.advance(200)
    const open=view.waiting({run:started.ids.run})[0]
    if(!open) continue
    // The first launch has reported and the second has not started.
    if(open.class==='question') betweenSteps=world.stamp(channels[0])
    await held(world.contract.answer({...caller,input:{handoff:open.id,digest:open.digest,
      decision:open.class==='question'?'answer':'approve',choice:null,text:open.class==='question'?'Yes.':null,shown:[]}}))
  }
  assert.ok(started.ids.run)
  assert.equal(channels.length,2)
  assert.equal(seen[0].own.ok,true,'the capability of the open launch works')
  assert.equal(betweenSteps.code,'not_connected','after its own report')
  assert.equal(seen[1].first.code,'not_connected','while the second launch runs')
  assert.equal(seen[1].own.requester.author.id,view.launch(view.run(started.ids.run).launches.at(-1)).launch.provider)
  // After a restart none stands and none is made: the second provider is followed to its report all the same.
  const launch=view.run(started.ids.run).launches.at(-1)
  assert.equal(view.launch(launch).settled,null)
  await world.restart()
  for(const channel of channels) assert.equal(world.stamp(channel).code,'not_connected','after a restart')
  const after=()=>world.parts.journal.view.launch(launch).settled
  for(let turn=0;turn<900 && !after();turn++){
    await new Promise(resolve=>setImmediate(resolve))
    await world.clock.advance(200)
  }
  assert.equal(after()?.receipt.outcome,'reported')
  assert.equal(channels.length,2,'what it calls after the restart reaches no tool')
  assert.equal(world.stamp(channels[1]).code,'not_connected')
  await world.close()
})

// Two launches of one run open at once: a provider that starts a second machine run over the bridge.
test('with two launches open at once a call and its key belong to the launch of its capability',async()=>{
  const built=structuredClone(forEngine('machine-run-bridge-draft','app'))
  const flow=forEngine('machine-run-workflow','app')
  const [,two,three]=flow.machines
  built.machines=structuredClone(flow.machines)
  built.request={action:'tasks.run',input:{machine:two.id,provider:'claude',goal:'Run the synthetic checks.'}}
  // Both providers use the same key: it is each one's own.
  const key='4e700000-0000-4000-8000-00000000000a'
  const draft=title=>({type:'tool',afterMs:200,tool:'notes_draft',input:{title,content:'A synthetic line.',key}})
  const check={type:'tool',afterMs:200,tool:'luma_check',input:{key}}
  const wait=afterMs=>({type:'progress',afterMs,text:'Still going.'})
  const report={type:'report',afterMs:400,text:'done',outcome:'reported',files:[]}
  const second={type:'tool',afterMs:200,tool:'tasks_run',
    input:{machine:three.id,provider:'codex',goal:'Run the other synthetic checks.',key:'4e700000-0000-4000-8000-00000000000c'}}
  const scripts=[[second,wait(5000),draft('From the first'),check,report],
    [draft('From the second'),wait(8000),check,wait(90000),report]]
  built.provider=scripts.map((events,at)=>({...built.provider[0],for:{...built.provider[0].for,nth:at+1},events,
    keeps:true,outcome:'reported'}))
  built.faults=[]
  const world=await createWorld({fixture:built})
  const channel={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:'none',handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const caller={channel,requester:world.stamp(channel).requester,signal:new AbortController().signal}
  const calls=[], inner=world.parts.toolCall
  let run=null
  const {view}=world.parts.journal
  world.parts.toolCall=async made=>{
    if(made.channel?.via!=='bridge') return inner(made)
    const author=made.requester.author.id
    const open=view.run(run).launches.filter(id=>!view.launch(id).settled).length
    const result=await inner(made)
    calls.push({tool:made.tool,title:made.input.title,author,open,result})
    return result
  }
  const started=await answered(world.clock,world.contract.start({...caller,input:{action:built.request.action,
    input:built.request.input,key:'6b8f0d3c-1111-4222-8333-00000000000a',separateFrom:null,wait:0,base:null,
    deadline:null,minted:false,review:false,tell:'client'}}))
  run=started.ids.run
  const of=(tool,author)=>calls.find(call=>call.tool===tool && call.author===author)
  for(let turn=0;turn<600 && calls.filter(call=>call.tool==='luma_check').length<2;turn++){
    await new Promise(resolve=>setImmediate(resolve))
    await world.clock.advance(200)
    const card=view.waiting({run})[0]
    if(card) await answered(world.clock,world.contract.answer({...caller,
      input:{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]}}))
  }
  const launches=view.run(run).launches
  assert.equal(launches.length,2)
  for(const launch of launches){
    const {provider}=view.launch(launch).launch
    const own=operationId(Buffer.from(built.secret,'utf8'),['bridge',run,launch,key])
    const drafted=of('notes_draft',provider), checked=of('luma_check',provider)
    assert.deepEqual([drafted.open,checked.open],[2,2],'both launches are open')
    assert.equal(drafted.result.ids.operation,own)
    assert.equal(checked.result.ids.operation,own,'the key finds its own operation')
  }
  await world.close()
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape(bridgeUnderTest(),'bridge'),[])
})
