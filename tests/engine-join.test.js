// Every merged part tried with the parts before it (Contract V, THE JOIN). A part whose file does not exist yet is a
// stand-in and is listed as open. A loaded part of a wrong shape fails here, with the part that brought it.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {answered,createWorld} from './simulator/world.js'
import {doubles,shapes,sameShape} from './simulator/doubles.js'
import {createStore} from './simulator/store.js'
import {canonical as fixtureCanonical,fixture,sha as fixtureShaOf} from './simulator/fixture.js'
import {executorSha,fixtureSha,forEngine,scripts,scriptSha} from './simulator/fixture-scripts.js'
import {canonical,sha} from '../hub/engine-identity.js'
import {compare,doors,effects,proofs,scopes} from '../hub/engine-contract.js'
import {rowProblems} from '../hub/action-registry.js'

// Which file brings each part and each port. This table is the test's own, so that the world's cannot mislead it.
const FILES={
  access:'hub/connections.js',isolation:'hub/engine-isolation.js',operations:'hub/engine-operations.js',
  limits:'hub/engine-limits.js',activity:'hub/engine-activity.js',gate:'hub/engine-gate.js',cards:'hub/engine-cards.js',
  handoffs:'hub/engine-handoffs.js',context:'hub/engine-context.js',routes:'hub/engine-routes.js',
  turns:'hub/engine-turns.js',machine:'hub/engine-machine.js',bridge:'hub/engine-bridge.js',
  scheduler:'hub/engine-workflow.js',control:'hub/engine-control.js',reconcile:'hub/engine-reconcile.js',
  engine:'hub/engine.js',contract:'hub/connector.js',channel:'hub/connector-channel.js',launcher:'hub/luma-mcp.js',
  codec:'hub/connector-mcp.js'
}
const PORT_FILES={clock:'clock',random:'clock',link:'machines',catalogue:'machines',models:'models',products:'products',
  web:'web',presence:'web',authority:'web'}
const exists=file=>existsSync(new URL('../'+file,import.meta.url))
const expectedOpen=()=>[
  ...Object.entries(FILES).filter(([,file])=>!exists(file)).map(([key])=>key),
  ...Object.entries(PORT_FILES).filter(([,name])=>!exists('tests/simulator/'+name+'.js')).map(([port])=>port)
].sort()

// What is wrong with the shape of the loaded parts and of the registry.
function misfits(world){
  const open=new Set(world.open())
  const parts=Object.keys(shapes).filter(key=>world.parts[key] && !open.has(key))
    .flatMap(key=>sameShape(world.parts[key],key).map(problem=>({key,...problem})))
  return [...parts,...rowProblems(world.parts.registry.actions,{effects,scopes,proofs,doors})]
}

const settle=()=>new Promise(resolve=>setImmediate(resolve))
const greeting=(requester='app')=>forEngine('greeting',requester)
const world=(options={})=>createWorld({fixture:greeting(),...options})
// An entry as a part returns it, with the head that its caller fills in.
const head=(built,extra)=>({epoch:built.epoch,workspace:built.workspaces[0].id,account:built.accounts[0].id,
  requester:{kind:'coordinator',id:built.coordinator,account:built.accounts[0].id,machine:built.coordinator,grant:'none',
    origin:'none'},run:null,step:null,operation:null,...extra})

test('the join test loads each part whose file exists and lists the stand-ins still open',async t=>{
  const built=greeting()
  const joined=await createWorld({fixture:built})
  assert.deepEqual([...joined.open()].sort(),expectedOpen())
  assert.deepEqual(misfits(joined),[])
  for(const key of Object.keys(FILES).filter(key=>key!=='operations'))
    assert.ok(joined.parts[key],'a part or its stand-in: '+key)
  assert.ok(joined.parts.operations && joined.parts.registry && joined.parts.journal)
  // the store holds the fixture: its rows, its connections and the Connections setting
  const {view}=joined.parts.journal
  assert.deepEqual(view.connections().map(record=>record.id),built.connections.map(record=>record.id))
  assert.equal(view.setting('connections'),true)
  assert.equal(view.rows('notes').length,built.rows.notes.length)
  assert.equal((await world({connections:false})).parts.journal.view.setting('connections')??false,false)
  t.diagnostic('open stand-ins: '+([...joined.open()].sort().join(', ')||'none'))
  await joined.close()
})

test('a loaded part with a wrong name or argument fails',async()=>{
  const wrong={createRoutes:()=>({pick(request){},changed(catalogue){}})}
  const joined=await world({modules:{'hub/engine-routes.js':wrong}})
  assert.equal(joined.open().includes('routes'),false,'a file that is there is no stand-in')
  assert.deepEqual(misfits(joined),[{key:'routes',function:'choose',problem:'missing'},
    {key:'routes',function:'changed',problem:'count'},{key:'routes',function:'pick',problem:'extra'}])
  await joined.close()
  await assert.rejects(world({modules:{'hub/engine-routes.js':{makeRoutes(){}}}}),/hub\/engine-routes\.js.*createRoutes/)
  // without the file the part is a stand-in, and it is listed
  const without=await world({modules:{'hub/engine-routes.js':null}})
  assert.equal(without.open().includes('routes'),true)
  assert.deepEqual(misfits(without),[])
  await without.close()
})

const channelOf=(built,requester)=>({
  via:requester==='agent'?'local':requester,account:built.accounts[0],constellation:built.constellation,
  workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:{app:'desktop',portal:'web',agent:'hub'}[requester],shares:0,
  label:requester==='agent'?'atlas':null,handle:requester==='portal'?'pairing-synthetic':null,capability:null,
  peer:{pid:4242,path:'/synthetic'},insideRun:false,
  proof:requester==='app'?'os-prompt':requester==='portal'?'passport-session':null})

// One start of the case's request, pressed by the owner where it waits: how it ended, its receipt and the report.
async function factsOf(name,requester){
  const built=forEngine(name,requester)
  const joined=await createWorld({fixture:built})
  const channel=channelOf(built,requester), signal=new AbortController().signal
  const stamped=joined.stamp(channel)
  assert.equal(stamped.ok,true,requester)
  const {action,input}=built.request
  let shown=await joined.contract.start({channel,requester:stamped.requester,signal,input:{action,input,
    key:'6b8f0d3c-1111-4222-8333-000000000001',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:false,tell:'client'}})
  let pressed=false
  for(let turn=0;turn<300 && ['running','waiting'].includes(shown.state);turn++){
    if(shown.state==='waiting' && !pressed){
      pressed=true
      const app=channelOf(built,'app'), {handoff}=shown.waiting
      await answered(joined.clock,joined.contract.answer({channel:app,requester:joined.stamp(app).requester,signal,
        input:{handoff,digest:joined.parts.journal.view.handoff(handoff).digest,decision:'approve',choice:null,text:null,
          shown:[]}}))
    }
    await settle()
    await joined.clock.advance(100)
    shown=await joined.contract.inspect({channel,requester:stamped.requester,signal,
      input:{operation:shown.ids.operation,wait:0}})
  }
  const {view}=joined.parts.journal
  const receipt=shown.ids.run?view.receipts(shown.ids.run)[0]??null:null
  const report=joined.report()
  await joined.close()
  return {state:shown.state,problem:shown.problem,receipt,report}
}

// While a stand-in is open the comparison is information. With none open it must hold.
function judge(facts,open){
  const [first]=Object.values(facts)
  const lines=Object.entries(facts).map(([requester,{state,problem,receipt}])=>{
    const differs=receipt && first.receipt?compare(first.receipt,receipt):['receipt']
    return {requester,state,problem,receipt:!!receipt,differs}
  })
  if(!open.length) assert.deepEqual(lines.filter(line=>line.differs.length),[],'the six facts of three requesters')
  return lines
}

test('one command and one greeting give equal facts for three requesters, as information until no stand-in is open',
  async t=>{
    const receipt={action:'a',version:1,target:{kind:'none',id:'none',revision:null},digest:'d',outcome:'done',proof:null}
    const equal={app:{state:'done',receipt},agent:{state:'done',receipt:{...receipt}}}
    const apart={...equal,agent:{state:'done',receipt:{...receipt,digest:'e'}}}
    assert.deepEqual(judge(equal,[]).flatMap(line=>line.differs),[])
    assert.throws(()=>judge(apart,[]),/six facts/)
    assert.throws(()=>judge({...equal,agent:{state:'denied',receipt:null}},[]),/six facts/)
    assert.deepEqual(judge(apart,['gate']).at(-1).differs,['digest'])

    const probe=await world()
    const open=probe.open()
    await probe.close()
    for(const name of ['draft-edit','greeting']){
      const facts={}
      for(const requester of ['app','portal','agent']){
        try{ facts[requester]=await factsOf(name,requester) }
        catch(error){
          if(!open.length) throw error
          // a stand-in never fails somebody else's review
          facts[requester]={state:'threw: '+error.message,problem:null,receipt:null}
        }
      }
      t.diagnostic(name+' '+JSON.stringify(judge(facts,open)))
    }
  })

test('a restart is a new engine over the same store',async()=>{
  const joined=await world()
  const {engine,parts,store}=joined
  const next=await joined.restart({crash:false})
  assert.equal(next,joined.engine)
  assert.notEqual(joined.engine,engine)
  assert.notEqual(joined.parts,parts)
  assert.notEqual(joined.parts.journal,parts.journal)
  assert.equal(joined.store,store)
  assert.equal(joined.parts.journal.view.connections().length,greeting().connections.length)
  await joined.close()
})

// An engine that shows when it was asked to recover. It stands in the place of the file, to be counted.
function countingEngine({slow=false}={}){
  const made=[]
  let release
  const gate=slow?new Promise(resolve=>{ release=resolve }):Promise.resolve()
  const module={createEngine({ports,parts}){
    const engine={recovered:0,started:[],ports,parts}
    for(const name of ['steer','pause','continue','stop','withdraw','answer','reconcile'])
      engine[name]=async request=>null
    engine.start=async request=>{ engine.started.push(request); return request.input }
    engine.recover=async()=>{ if(made.indexOf(engine)) await gate; engine.recovered++ }
    engine.close=()=>{}
    made.push(engine)
    return engine
  }}
  return {made,module,release:()=>release?.()}
}
// The contract in its place: it hands a start straight to the engine.
const passing={
  createContract({engine}){
    const contract={}
    for(const name of ['describe','inspect','steer','pause','continue','stop','withdraw','answer','reconcile'])
      contract[name]=async request=>null
    contract.start=async request=>engine.start(request)
    return contract
  },
  createStamp:()=>channel=>({ok:true,requester:channel}),
  createToolCall:()=>async call=>null
}

test('a restart has recovered once when it answers',async()=>{
  const counting=countingEngine({slow:true})
  const joined=await world({modules:{'hub/engine.js':counting.module}})
  assert.deepEqual(counting.made.map(engine=>engine.recovered),[0],'a first engine reads and starts nothing')
  let answered=false
  const restarted=joined.restart({crash:false}).then(()=>{ answered=true })
  for(let i=0;i<5;i++) await settle()
  assert.equal(answered,false,'not before recover resolves')
  counting.release()
  await restarted
  assert.deepEqual(counting.made.map(engine=>engine.recovered),[0,1])
  await joined.close()
})

test('a crash drops what was not flushed',async()=>{
  const built=greeting()
  for(const [crash,kept] of [[true,0],[false,1]]){
    const joined=await createWorld({fixture:built})
    await joined.parts.journal.transact(()=>(
      {entries:[{...head(built,{run:'run_synthetic'}),type:'event',name:'progress',value:'synthetic'}]}))
    assert.equal(joined.parts.journal.after('run_synthetic',0).length,1)
    await joined.restart({crash})
    assert.equal(joined.parts.journal.after('run_synthetic',0).length,kept,'crash '+crash)
    assert.equal(joined.parts.journal.view.connections().length,built.connections.length,'what was flushed stands')
    await joined.close()
  }
})

test('after a restart the old engine writes and counts nothing',async()=>{
  const built=greeting()
  const counting=countingEngine()
  const joined=await createWorld({fixture:built,modules:{'hub/engine.js':counting.module}})
  await joined.restart({crash:true})
  const [old,current]=counting.made
  const bytes=joined.store.bytes().length, report=joined.report()
  const call=ports=>[
    ports.products.read(current.parts.journal.view,{action:'notes.read',input:{},target:{},requester:null,choice:null,
      allowed:()=>true}),
    ports.link.send(built.coordinator,{id:'1',op:'lookup',body:{}}),
    ports.link.send(built.coordinator,{id:'2',op:'inventory',body:{}}),
    ports.catalogue.refresh(built.coordinator),
    ports.models.call({call:'call_synthetic',purpose:'reasoning-only',route:null,parts:[],tools:[]},
      new AbortController().signal)
  ]
  const answers=call(old.ports)
  let heard=false
  for(const answer of answers) Promise.resolve(answer?.[Symbol.asyncIterator]?.().next()??answer)
    .then(value=>{ if(value!==undefined) heard=true },()=>{ heard=true })
  for(let i=0;i<5;i++) await settle()
  assert.equal(heard,false,'the old ports answer nothing')
  assert.deepEqual(joined.report(),report,'and count nothing')
  await assert.rejects(old.parts.journal.transact(()=>(
    {entries:[{...head(built),type:'setting',name:'connections',value:false}]})),/writer_held/)
  assert.equal(joined.store.bytes().length,bytes)
  assert.equal(current.parts.journal.view.setting('connections'),true)
  // the same calls of the new engine are counted
  current.ports.products.read(current.parts.journal.view,{action:'notes.read',input:{},target:{},requester:null,
    choice:null,allowed:()=>true})
  await current.ports.catalogue.refresh(built.coordinator)
  assert.equal(joined.report().reads,report.reads+1)
  assert.equal(joined.report().probes,report.probes+1)
  await joined.close()
})

test('a frozen port is guarded and counted like any other',async()=>{
  const counting=countingEngine()
  const port=Object.freeze({read:()=>'read',item:()=>null})
  const joined=await world({modules:{'hub/engine.js':counting.module,'tests/simulator/products.js':{products:()=>port}}})
  const [{ports}]=counting.made
  assert.equal(ports.products.read(),'read')
  assert.equal(joined.report().reads,1)
  await joined.restart({crash:true})
  assert.equal(ports.products.read(),undefined)
  assert.equal(joined.report().reads,1)
  await joined.close()
})

test('a surface sends its kept message to the new engine',async()=>{
  const counting=countingEngine()
  const joined=await world({modules:{'hub/engine.js':counting.module,'hub/connector.js':passing}})
  const {contract,stamp,toolCall}=joined
  const message={channel:null,requester:null,input:{action:'luma.ask',key:'kept'},signal:undefined}
  assert.equal(await contract.start(message),message.input)
  // a call that is open at the restart is lost
  counting.made[0].start=()=>new Promise(()=>{})
  const open=assert.rejects(contract.start(message),/^Error: restarted$/)
  await settle()
  await joined.restart({crash:true})
  await open
  assert.equal(joined.contract,contract)
  assert.equal(joined.stamp,stamp)
  assert.equal(joined.toolCall,toolCall)
  assert.equal(await contract.start(message),message.input)
  assert.deepEqual(counting.made.at(-1).started,[message])
  await joined.close()
})

test('a copy is a restore, an upgrade or a backup',async()=>{
  // Access in its place, to see what a restore asks of it.
  const asked=[]
  const access={createAccess:()=>({
    applying:()=>({entries:[],changed:[]}),
    set(view,{name,value}){
      asked.push(['set',name,value])
      return {ok:true,entries:[{type:'setting',name,value}]}
    },
    change(view,change){
      asked.push([change.op,change.by,change.id])
      return {ok:true,entries:[{type:'connection',record:view.connection(change.id)}]}
    }
  })}
  const built=greeting()
  const ended={...built.connections[1],id:'conn_'+'e'.repeat(32),base:'ended'}
  const joined=await createWorld({fixture:{...built,connections:[...built.connections,ended]},
    modules:{'hub/connections.js':access}})
  const holds=built.connections.map(record=>['restore','backup',record.id])
  // what each leaves behind: the Connections setting, and what it asked of access (Contract V)
  const off=['set','connections',false]
  for(const [as,setting,changes] of [['restore',false,[off,...holds]],['upgrade',false,[off]],['backup',true,[]]]){
    asked.length=0
    const copy=await joined.copy(as)
    assert.notEqual(copy.store,joined.store,as)
    assert.notEqual(copy.engine,joined.engine,as)
    const {view}=copy.parts.journal
    assert.equal(view.setting('connections'),setting,as)
    assert.deepEqual(asked,changes,as)
    assert.equal(view.connections().length,3,as)
    assert.equal(view.rows('notes').length,built.rows.notes.length,as)
    assert.equal(joined.parts.journal.view.setting('connections'),true,'what the copy writes stays in the copy')
    await copy.close()
  }
  await assert.rejects(joined.copy('clone'),/restore, upgrade or backup/)
  await joined.close()
})

test('machines and models share one fault player, and each machine gets the scripts of the fixture',async()=>{
  const made=[], given={}
  const player=rows=>{ made.push(rows); return {play:()=>null,used:()=>[]} }
  const modules={
    'tests/simulator/evidence.js':{player},
    'tests/simulator/machines.js':{machines:(list,options)=>{
      given.list=list
      given.machines=options
      return {link:{send:async()=>({ok:true})},catalogue:{},counts:()=>({effects:0,launches:0,byOperation:{}})}
    }},
    'tests/simulator/models.js':{models:(script,options)=>{ given.models=options; return {kept:()=>null} }},
    'tests/simulator/web.js':{web:(pages,options)=>{ given.web=options; return {} },presence:()=>({}),
      authority:()=>({epoch:()=>7,revocations:()=>[]})}
  }
  const built=forEngine('machine-run','app')
  const joined=await createWorld({fixture:built,modules})
  assert.deepEqual(made,[built.faults])
  assert.equal(given.machines.schedule,given.models.schedule)
  assert.equal(given.models.clock,joined.clock)
  assert.equal(given.web.clock,joined.clock)
  for(const [at,machine] of given.list.entries())
    assert.deepEqual(machine.script,{...built.machines[at].script,provider:built.provider,effects:built.effects})
  await joined.close()
  // a player that is handed in is the one that both get
  const handed={play:()=>null,used:()=>[]}
  made.length=0
  const other=await createWorld({fixture:built,faults:handed,modules})
  assert.deepEqual(made,[])
  assert.equal(given.machines.schedule,handed)
  assert.equal(given.models.schedule,handed)
  await other.close()
})

test('a press moves the clock until an answer that waits is there',async()=>{
  const waiting={createContract({ports}){
    const contract=passing.createContract({engine:{}})
    contract.answer=async request=>{ await ports.clock.sleep(20000); return 'answered' }
    return contract
  },createStamp:passing.createStamp,createToolCall:passing.createToolCall}
  const joined=await world({modules:{'hub/connector.js':waiting}})
  const before=joined.clock.now()
  assert.equal(await answered(joined.clock,joined.contract.answer({})),'answered')
  assert.equal(joined.clock.now()-before,20000)
  await assert.rejects(answered(joined.clock,Promise.reject(new Error('refused'))),/refused/)
  await assert.rejects(answered(joined.clock,new Promise(()=>{})),/no reply in 60 s/)
  await joined.close()
})

test('what the world writes carries its epoch, and a copy keeps the one that was reached',async()=>{
  const joined=await world({epoch:3})
  assert.equal(joined.authority.epoch(),3)
  assert.equal(joined.parts.journal.view.epoch(),3)
  joined.authority.raise()
  for(const as of ['restore','upgrade','backup']){
    const copy=await joined.copy(as)
    assert.equal(copy.authority.epoch(),4,as)
    assert.equal(copy.parts.journal.view.epoch(),as==='backup'?3:4,as)
    await copy.close()
  }
  await joined.close()
})

test('a hub-store row that would not be played is refused with a plain message',async()=>{
  const built=forEngine('lost-commit-reply','app')
  const row=built.faults.find(fault=>fault.hop==='hub-store')
  assert.ok(row)
  await assert.rejects(createWorld({fixture:built,faults:[...built.faults,{...row,nth:2}]}),/one hub-store row/)
  const given=createStore({clock:{sleep:async()=>{}}})
  await assert.rejects(createWorld({fixture:built,store:given}),/hub-store row.*store that was handed in/)
  // without such a row a store of one's own is taken, and a copy of a world that had one plays it no more
  await (await createWorld({fixture:greeting(),store:createStore({clock:{sleep:async()=>{}}})})).close()
  const joined=await createWorld({fixture:built})
  await (await joined.copy('backup')).close()
  await joined.close()
})

test('the figures of the report count what the store and the machines were given',async t=>{
  // counted from known writes, so that the counting holds before any engine does
  const built=greeting()
  const joined=await createWorld({fixture:built})
  const start=joined.report()
  assert.deepEqual([start.effects,start.launches,start.cards,start.writes.appends,start.runBytes],[0,0,0,0,0])
  const [note]=built.rows.notes
  const {entries:raised,changes}=doubles({lib:{contract:await import('../hub/engine-contract.js'),
    identity:await import('../hub/engine-identity.js'),operations:await import('../hub/engine-operations.js'),
    registry:await import('../hub/action-registry.js')}}).parts.handoffs.raise(null,{run:'run_synthetic',step:0,
    operation:'op_synthetic',class:'start',reason:null,target:{kind:'note',id:note.id,revision:1},card:{},
    digest:'digest-synthetic',pinned:[],decline:null,prompt:null,expires:built.at+1,control:'press',private:false,
    answerers:'owner',candidates:[]})
  await joined.parts.journal.transact(()=>({entries:raised.map(entry=>({...head(built),...entry})),
    changes:[...changes,{table:'notes',id:note.id,value:{...note,revision:note.revision+1,operation:'op_synthetic',
      digest:'digest-synthetic'}}]}),{flush:true})
  const counted=joined.report()
  assert.deepEqual([counted.effects,counted.cards,counted.writes.appends,counted.writes.flushes],[1,1,1,1])
  assert.ok(counted.runBytes>0 && counted.runBytes<counted.writes.bytes)
  const open=joined.open()
  await joined.close()

  // the three cases: with no stand-in open the figures must be these
  const wanted=[['draft-edit','app',{effects:1,launches:0,cards:0}],['machine-run','app',{launches:1}],
    ['machine-run','agent',{launches:1,cards:1}]]
  for(const [name,requester,figures] of wanted){
    let report
    try{ report=(await factsOf(name,requester)).report }
    catch(error){
      if(!open.length) throw error
      t.diagnostic(name+' '+requester+' threw: '+error.message)
      continue
    }
    const {effects,launches,cards,writes,runBytes}=report
    t.diagnostic(name+' '+requester+' '+JSON.stringify({effects,launches,cards,writes,runBytes}))
    if(open.length) continue
    for(const [figure,value] of Object.entries(figures)) assert.equal(report[figure],value,name+' '+requester+' '+figure)
    assert.ok(writes.appends>0 && writes.flushes>0 && runBytes>0 && runBytes<writes.bytes,name+' '+requester)
  }
})

test("the fixture's own canonical form equals the engine's",()=>{
  const samples=[fixture,{b:[1,-0,1.5,1e21,null,true],a:'é',nested:{z:[],y:{}}},{['é']:1,f:2},
    ...['greeting','draft-edit','machine-run'].map(name=>forEngine(name,'app'))]
  for(const value of samples) assert.equal(fixtureCanonical(value),canonical(value))
  assert.equal(fixtureShaOf(fixture),sha(fixture))
  assert.equal(fixtureSha,sha(fixture))
  for(const name of Object.keys(fixture.requests)){
    const {model,today,faults,provider,effects:outcomes}=scripts[name]
    assert.equal(scriptSha(name),sha({model,today,faults}),name)
    assert.equal(executorSha(name),sha({provider,effects:outcomes}),name)
  }
})
