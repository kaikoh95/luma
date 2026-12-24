// The end of a machine run as an event (Contract M, follow), and the link that a host makes (Contract 4E). The real
// executor, a real journal and a scripted clock. All of it is synthetic.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import * as registry from '../hub/action-registry.js'
import * as contract from '../hub/engine-contract.js'
import {createExecutor} from '../hub/engine-executor.js'
import {startHost} from '../hub/engine-host.js'
import * as identity from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {createMachine} from '../hub/engine-machine.js'
import * as operations from '../hub/engine-operations.js'
import {createReconcile} from '../hub/engine-reconcile.js'
import {hostSecrets} from '../hub/host-secrets.js'
import {clock as scriptedClock} from './simulator/clock.js'
import {doubles} from './simulator/doubles.js'
import {fixture} from './simulator/fixture.js'
import {products} from './simulator/products.js'
import {createStore} from './simulator/store.js'
import {presence} from './simulator/web.js'

const {limits}=contract
const root=fileURLToPath(new URL('..',import.meta.url))
const T0=1800000000000
const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', home='44444444-4444-4444-8444-444444444444'
const RUN='run_'+'a'.repeat(32), OP='op_'+'b'.repeat(32), CHAT='chat_'+'c'.repeat(32)
const settle=async(turns=60)=>{ for(let i=0;i<turns;i++) await new Promise(setImmediate) }

const route={id:'route-a',provider:'codex',connection:'provider-connection',type:'cli',host:home,
  model:'synthetic-model',effort:null,holds:['machine-run'],permissions:['default'],
  takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:'unpriced',cap:'bounded',bridge:false,
  relaysPrompts:true,reportedMode:null,revision:'r1',seenAt:T0,found:'yes',ready:'yes',allowed:'yes',available:'yes',
  reason:null}
const owner=contract.requester({kind:'coordinator',id:home,account:{id:account,standing:'owner'},constellation,
  workspace,machine:home,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'}})
const agent=contract.requester({kind:'connection',id:'conn_synthetic',account:{id:account,standing:'owner'},
  constellation,workspace,machine:home,grant:1,origin:{connection:'conn_synthetic',grant:1},
  author:{kind:'connection',id:'conn_synthetic',label:'none'}})
const approver={kind:'coordinator',id:home,surface:'app',proofClass:'os-prompt',card:'hand_synthetic',
  digest:'sha256:synthetic',at:T0}

// One world: the driver and the executor on one scripted clock, with the test's own link between them.
async function world({requester=owner}={}){
  const clock=scriptedClock({at:T0})
  const made=doubles({lib:{contract,identity,registry}})
  made.set('catalogue.routes',()=>[route])
  made.set('catalogue.machine',()=>({hosts:true,shared:false,class:'desktop',account,online:true}))
  made.set('catalogue.consented',()=>true)
  made.set('catalogue.installed',()=>({ok:true,reason:null}))
  made.set('isolation.mayRead',()=>true)
  made.set('routes.choose',()=>({ok:true,route,why:'synthetic'}))
  let paused=false
  made.set('access.stateOf',()=>paused?{state:'paused',code:'paused'}:{state:'active',code:null})
  const journal=openJournal({store:createStore({clock}),clock,moves:contract.moves,versions:[1,0]})

  const far={emit:null,answers:[],stops:0,sent:[],old:false,drop:()=>false}
  const provider={consented:()=>true,installed:()=>({ok:true,reason:null}),revision:()=>'r1',modes:()=>['default'],
    start(order,{emit}){
      far.emit=emit
      return {stop(){ far.stops++; emit({type:'stopped'}) },answer(given){ far.answers.push(given) }}
    }}
  const executor=createExecutor({machine:home,store:createStore({clock}),limits,provider,clock,
    perform:async()=>{ throw new Error('no') },authority:{epoch:()=>1}})
  const noReply=()=>new Error('no_reply')
  const link={async send(to,message,signal){
    const {op,body}=message
    far.sent.push({op,body,at:clock.now()-T0})
    if(signal?.aborted) throw noReply()
    const fate=far.drop(message)
    if(fate==='request') throw noReply()
    // A machine from before this step knows no wait.
    const given=far.old && op==='poll'?{...message,body:{operation:body.operation,after:body.after}}:message
    let abort
    const aborted=new Promise((done,reject)=>{ abort=()=>reject(noReply()); signal?.addEventListener('abort',abort) })
    try{
      const reply=await Promise.race([executor.receive(structuredClone(given)),aborted])
      if(fate) throw noReply()
      return reply
    }finally{ signal?.removeEventListener('abort',abort) }
  }}

  const parts=Object.fromEntries(['access','isolation','handoffs','cards','routes','bridge'].map(key=>[key,made.parts[key]]))
  const build=()=>createMachine({...parts,products:made.ports.products,link,catalogue:made.ports.catalogue,clock,
    newId:made.ports.newId,limits})

  const ref=({kind,id,account:held,machine,grant,origin})=>({kind,id,account:held.id,machine,grant,origin})
  const write=fn=>journal.transact(view=>{
    const given=fn(view)
    return {...given,entries:(given.entries??[]).map(entry=>
      ({epoch:1,workspace,account,requester:ref(requester),run:RUN,step:0,operation:OP,...entry}))}
  },{flush:true})
  const input={machine:home,provider:'codex',goal:'Synthetic goal.'}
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
    async record(fn,{claim=false}={}){
      const run=journal.view.run(RUN)
      if(closed) throw Object.assign(new Error('halted'),{state:'unavailable',code:'coordinator_offline'})
      if(!claim && (run.stop || run.paused))
        throw Object.assign(new Error('halted'),{state:run.stop?'stopped':'blocked',code:null})
      let value
      await write(view=>{ const given=fn(view); value=given.value; return given })
      return value
    },
    event(){}}

  const part=build()
  const intend=async({deadline}={})=>{
    const prepared=part.prepare(journal.view,{run:RUN,step:0,operation:OP,launchId:'op_'+'d'.repeat(32),attempt:1,
      requester,rights:{providers:'all'},choice:{machine:home,provider:'codex',model:null,effort:null,mode:null},
      goal:'Synthetic goal.',continuity:null,references:[],needsApprover:requester===agent,
      approver:requester===agent?approver:null})
    assert.equal(prepared.ok,true,prepared.code)
    if(deadline) prepared.launch.deadline=prepared.entries[0].launch.deadline=deadline
    await write(()=>({entries:prepared.entries,changes:prepared.changes}))
    return prepared.launch
  }
  const entries=type=>journal.after(RUN,0).filter(entry=>entry.type===type)
  const handoffs=()=>journal.view.run(RUN).handoffs.map(id=>journal.view.handoff(id))
  const press=()=>write(view=>{
    const [open]=view.waiting({run:RUN})
    const answered=made.parts.handoffs.answer(view,{handoff:open.id,digest:open.digest,decision:'approve',choice:null,
      text:null,requester:owner,channel:{via:'app',proof:'os-prompt'}})
    return {entries:[...answered.entries,{type:'state',of:0,from:'waiting',to:'running',reason:null}],
      changes:answered.changes}
  })
  // Moves the clock in small steps, so that what a timer woke reaches its next wait.
  const pass=async ms=>{
    for(let left=ms;left>0;left-=100){ await clock.advance(Math.min(100,left)); await settle() }
  }
  return {made,clock,journal,executor,far,link,build,part,handle,write,intend,entries,handoffs,press,pass,
    pause(){ paused=true; ending.abort() },
    askStop:async()=>{
      await write(()=>({entries:[{type:'stop.asked',step:null,by:ref(owner)}]}))
      ending.abort()
    },
    close(){ closed=true; ending.abort() },
    reopen(){ closed=false; ending=new AbortController(); handle.signal=ending.signal },
    since:()=>clock.now()-T0,
    ops:name=>far.sent.filter(message=>message.op===name)}
}

const ask={type:'prompt',prompt:'p1',text:'May I run the synthetic check?',choices:[],expires:T0+600000}
const report={type:'report',text:'Synthetic report.',outcome:'reported',files:[]}

test('with a simulated clock: a report 40 ms after a poll began is settled at 40 ms and not at 1,000. An open prompt is answered within limits.pollMs. A far end that does not know wait is asked once a second and never faster',async()=>{
  const quick=await world()
  let driven=quick.part.dispatch(quick.handle,await quick.intend())
  await settle()
  assert.deepEqual(quick.ops('poll').map(message=>[message.at,message.body.wait]),[[0,20000]])
  await quick.clock.advance(40)
  quick.far.emit(report)
  await settle()
  assert.equal(quick.entries('launch.settled').length,1)
  assert.equal(quick.entries('launch.settled')[0].receipt.at,T0+40)
  assert.equal((await driven).state,'reported')

  const prompted=await world()
  driven=prompted.part.dispatch(prompted.handle,await prompted.intend())
  await settle()
  prompted.far.emit(ask)
  await settle()
  assert.equal(prompted.handoffs().length,1)
  assert.equal(prompted.ops('poll').at(-1).body.wait,limits.pollMs)
  await prompted.pass(300)
  await prompted.press()
  const pressedAt=prompted.since()
  await prompted.pass(limits.pollMs)
  assert.equal(prompted.far.answers.length,1)
  assert.ok(prompted.ops('answer')[0].at-pressedAt<=limits.pollMs)
  prompted.far.emit(report)
  await settle()
  assert.equal((await driven).state,'reported')

  const old=await world()
  old.far.old=true
  driven=old.part.dispatch(old.handle,await old.intend())
  await settle()
  await old.pass(5000)
  const at=old.ops('poll').map(message=>message.at)
  assert.deepEqual(at,[0,1000,2000,3000,4000,5000])
  old.far.emit(report)
  await old.pass(limits.pollMs)
  assert.equal((await driven).state,'reported')
})

test('gate list line 66: the reply to answer is lost, then the one to stop, each before and after it was carried out: one answer and one stop at the provider, and one receipt. A prompt of a provider goes through a restart of the coordinator',async()=>{
  const w=await world()
  const launch=await w.intend()
  const first=w.part.dispatch(w.handle,launch)
  await settle()
  w.far.emit(ask)
  await settle()
  assert.equal(w.handoffs().length,1)
  w.close()
  assert.equal((await first).state,'unavailable')

  w.reopen()
  await w.press()
  const fates={answer:['request','reply'],stop:['request','reply']}
  w.far.drop=message=>fates[message.op]?.shift()??false
  const second=w.build().follow(w.handle,w.journal.view.launch(launch.operation).launch,0)
  await settle()
  await w.pass(3*limits.pollMs)
  assert.equal(w.ops('answer').length,3)
  assert.equal(w.far.answers.length,1)
  assert.equal(w.handoffs().length,1)

  await w.askStop()
  await settle()
  await w.pass(3*limits.pollMs)
  assert.equal((await second).state,'stopped')
  assert.ok(w.ops('stop').length>=2,'the lost stop was sent again')
  assert.equal(w.far.stops,1)
  assert.equal(w.entries('launch.settled').length,1)
})

test('a stop, a pause of the connection and the deadline each break a held poll at once',async()=>{
  const stopped=await world()
  let driven=stopped.part.dispatch(stopped.handle,await stopped.intend())
  await settle()
  await stopped.clock.advance(300)
  await stopped.askStop()
  await settle()
  assert.deepEqual(stopped.ops('stop').map(message=>message.at),[300])
  assert.equal((await driven).state,'stopped')

  const held=await world({requester:agent})
  driven=held.part.dispatch(held.handle,await held.intend())
  await settle()
  await held.clock.advance(300)
  held.pause()
  await settle()
  assert.deepEqual(held.ops('stop').map(message=>message.at),[300])
  assert.deepEqual([(await driven).state,(await driven).code],['blocked','paused'])

  const late=await world()
  driven=late.part.dispatch(late.handle,await late.intend({deadline:T0+5000}))
  await settle()
  assert.equal(late.ops('poll')[0].body.wait,5000)
  await late.pass(5000)
  assert.deepEqual(late.ops('stop').map(message=>message.at),[5000])
  await late.pass(limits.pollMs)
  await driven
})

const usageEvent={type:'usage',input:10,output:4,cached:3,source:'provider'}
const extras={cacheWrite:2,cost:{currency:'USD',amount:1234}}

test('cacheWrite and cost of a usage event reach launch.settled, by follow and by the reconcile after a restart alike, and a usage event without them leaves cacheWrite unknown and no cost',async()=>{
  const counts={input:10,cacheRead:3,output:4,reasoning:'unknown',source:'provider'}
  for(const [extra,expected] of [[extras,{...counts,...extras}],[{},{...counts,cacheWrite:'unknown'}]]){
    const followed=await world()
    const driven=followed.part.dispatch(followed.handle,await followed.intend())
    await settle()
    followed.far.emit({...usageEvent,...extra})
    followed.far.emit(report)
    await settle()
    await driven
    assert.deepStrictEqual(followed.entries('launch.settled')[0].usage,expected)

    // Nothing drives the run here: the machine ends it, and the reconciler reads the report.
    const lost=await world()
    const launch=await lost.intend()
    await lost.executor.launch({launch,capability:null})
    lost.far.emit({...usageEvent,...extra})
    lost.far.emit(report)
    await settle()
    const reconcile=createReconcile({link:lost.link,models:lost.made.ports.models,products:lost.made.ports.products,
      clock:lost.clock,newId:lost.made.ports.newId})
    const found=await reconcile.gather(lost.journal.view,OP)
    const settled=reconcile.settle(lost.journal.view,found)
    assert.deepStrictEqual(settled.entries[0].usage,expected)
    // The journal takes what the reconciler wrote.
    await lost.write(()=>({entries:settled.entries,changes:settled.changes}))
    assert.deepStrictEqual(lost.entries('launch.settled')[0].usage,expected)
  }
})

// ---------------------------------------------------------------- the host

function hostFolder(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-end-'))
  const hosts=[]
  t.after(async()=>{
    for(const host of hosts) await host.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const clock=scriptedClock({at:fixture.at})
  const stand=doubles({lib:{contract,identity,operations,registry}})
  const start=async link=>{
    const host=await startHost({dir,secrets:hostSecrets({dir}),portal:null,fence:false,program:'1.0.0',
      account:fixture.accounts[0].id,workspace:fixture.workspaces[0].id,
      ports:{link,catalogue:stand.ports.catalogue,models:stand.ports.models,web:stand.ports.web,
        products:products({clock}),presence:presence(),clock}})
    hosts.push(host)
    return host
  }
  return {dir,start}
}

test('link as a function: called once, may is a no before the engine stands, and close comes after the journal',async t=>{
  const folder=hostFolder(t)
  const calls=[]
  let early, host, closedAfterJournal=null, closes=0
  const link=async given=>{
    calls.push(given)
    early=given.may('op_'+'e'.repeat(32))
    return {send:async()=>({ok:true}),async close(){
      closes++
      closedAfterJournal=await host.parts.journal.transact(()=>({entries:[]}),{flush:true,lane:'owner'})
        .then(()=>false,()=>true)
    }}
  }
  host=await folder.start(link)
  assert.equal(calls.length,1)
  assert.equal(early.ok,false)
  const [given]=calls
  assert.deepEqual(Object.keys(given).sort(),['dir','epoch','machine','made','may','program','secret'])
  assert.deepEqual([given.machine,given.dir,given.program,given.epoch],[host.machine,folder.dir,'1.0.0',host.epoch()])
  // The engine stands now, and it knows no such operation.
  assert.deepEqual(given.may('op_'+'e'.repeat(32)),{ok:false,state:'blocked',code:'not_found'})
  // A secret is made once, also for two that ask at the same time, and the record keeps it.
  const [a,b]=await Promise.all([given.secret('synthetic-link'),given.secret('synthetic-link')])
  assert.ok(Buffer.isBuffer(a) && a.length===32)
  assert.deepEqual(a,b)
  assert.equal(closes,0)
  await host.close()
  await host.close()
  assert.equal(closes,1)
  assert.equal(closedAfterJournal,true)
  let again
  await (await folder.start(async next=>{
    again=await next.secret('synthetic-link')
    return {send:async()=>({ok:true}),close:async()=>{}}
  })).close()
  assert.deepEqual(again,a)
})

test('link gets made as the record stood before the store was opened',async t=>{
  const folder=hostFolder(t)
  const seen=[]
  const link=async({made})=>{
    seen.push(made)
    return {send:async()=>({ok:true}),close:async()=>{}}
  }
  await (await folder.start(link)).close()
  await (await folder.start(link)).close()
  assert.deepEqual(seen,[false,true])
})

// ---------------------------------------------------------------- the script

test('gate list, machine-poll: node tests/products/machine-end.js --smoke runs machine-run-workflow of the simulator and prints luma-added-ms. --before <checkout> takes hub/engine-machine.js and hub/engine-executor.js of that folder for a second series and prints both. Without it, it prints the figure of this checkout alone and says so, and --smoke needs none. The smoke proves the script, the record is main\'s',()=>{
  const run=(...more)=>spawnSync(process.execPath,[join(root,'tests/products/machine-end.js'),'--smoke',...more],
    {cwd:root,encoding:'utf8',timeout:40000,killSignal:'SIGKILL'})
  const alone=run()
  assert.equal(alone.status,0,alone.stderr)
  assert.match(alone.stdout,/luma-added-ms this checkout: \d+/)
  assert.match(alone.stdout,/this checkout alone/)
  assert.doesNotMatch(alone.stdout,/luma-added-ms before:/)
  // With this checkout as the one before, both series are the same code.
  const both=run('--before',root)
  assert.equal(both.status,0,both.stderr)
  assert.match(both.stdout,/luma-added-ms before: \d+/)
  assert.match(both.stdout,/luma-added-ms this checkout: \d+/)
})
