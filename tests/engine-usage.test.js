// Contracts L and J from step 5 on: a usage row keeps its cache writes and, where the route has a price, what it cost
// at that price. The engine runs over the simulator's world. Only turns and machine are stand-ins, which is where a
// price comes in. All of it is synthetic.
import test from 'node:test'
import assert from 'node:assert/strict'
import {contractVersion,limits,moves} from '../hub/engine-contract.js'
import {openJournal} from '../hub/engine-journal.js'
import {createActivity} from '../hub/engine-activity.js'
import * as realLimits from '../hub/engine-limits.js'
import * as realMachine from '../hub/engine-machine.js'
import {createStore} from './simulator/store.js'
import {createWorld,answered} from './simulator/world.js'
import {app} from './simulator/surfaces.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {fixture} from './simulator/fixture.js'

const PRICE={currency:'USD',source:'synthetic list',at:1000,
  input:3000000,cacheRead:300000,cacheWrite:3750000,output:15000000}
const counts=(input,cacheRead,cacheWrite,output,reasoning=0,source='provider')=>
  ({input,cacheRead,cacheWrite,output,reasoning,source})
const NONE=counts('unknown','unknown','unknown','unknown','unknown','unknown')
const cost=amount=>({currency:'USD',amount,source:PRICE.source,at:PRICE.at,basis:'estimate'})
const own=amount=>({currency:'USD',amount})
const reported=(amount,at)=>({currency:'USD',amount,source:'provider',at,basis:'reported'})

const s1=fixture.machines[1].id
const ROUTE={connection:'pc-claude-s1',provider:'claude',type:'cli',model:'made-up-model',effort:null,host:s1,revision:'r1'}

// price left out writes an entry as from before step 5.
const priced=price=>price===undefined?{}:{price}

// A turn that makes the calls of the script, one after another, and may hand over to a machine before it ends.
const standInTurns=(script,handOver)=>({createTurns({newId}){
  const intended=(run,call,{price,attempt=1})=>({type:'call.intended',run,call,purpose:'reasoning-only',route:ROUTE,
    parts:{other:5},transportBytes:5,restrictedTo:'none',
    caps:{calls:limits.dispatch.calls,outputBytes:limits.dispatch.outputBytes,wallMs:limits.dispatch.wallMs},
    attempt,...priced(price)})
  const settled=(run,call,{usage,outcome='answered'})=>({type:'call.settled',run,call,outcome,kept:false,usage,reply:null,
    partial:false})
  const calls=[]
  return {
    calls,
    first(view,{run}){
      calls.push(newId('call_'))
      return {ok:true,call:{call:calls[0]},entries:[intended(run,calls[0],script[0])]}
    },
    async run(RUN){
      for(let at=1;at<script.length;at++){
        const call=newId('call_')
        await RUN.record(()=>({entries:[settled(RUN.id,calls[at-1],script[at-1]),intended(RUN.id,call,script[at])],
          changes:[],value:null}),{flush:true,point:'handover'})
        calls.push(call)
      }
      if(handOver) await RUN.step({action:'tasks.run',input:{machine:s1,provider:'claude',goal:'Count the files.'},
        callId:calls.at(-1),place:0})
      const reply=await RUN.text('A synthetic reply.',RUN.requester.author)
      return {state:'done',code:null,reply:reply.id,entries:[settled(RUN.id,calls.at(-1),script.at(-1))],
        changes:[reply.change]}
    }
  }
}})

// The real machine part, with the price on its launch and a provider run that reports at once.
const standInMachine=(launched,made)=>({createMachine(deps){
  const real=realMachine.createMachine(deps)
  return {...real,
    prepare(view,spec){
      const prepared=real.prepare(view,spec)
      if(!prepared.ok) return prepared
      return {...prepared,entries:prepared.entries.map(entry=>
        entry.type==='launch.intended'?{...entry,...priced(launched.price)}:entry)}
    },
    async dispatch(RUN,LAUNCH){
      made.push(LAUNCH)
      const report=await RUN.text('All counted.',RUN.requester.author)
      await RUN.record(()=>{
        const view=RUN.view(), {operation}=view.launch(LAUNCH.operation)
        return {value:null,changes:[report.change],entries:[{type:'launch.settled',report:report.id,files:[],
          usage:launched.usage,receipt:{v:1,id:'rcpt_launch',operation,action:'tasks.run',version:1,target:LAUNCH.target,
            digest:LAUNCH.digest,run:LAUNCH.run,step:LAUNCH.step,epoch:1,executor:{kind:'provider',machine:LAUNCH.machine},
            attempt:1,outcome:'reported',proof:'reported_by_provider',revision:null,
            evidence:{kind:'report',ref:report.id,sha:'sha256:r'},approver:null,
            requester:view.operation(operation).requester,at:deps.clock.now()}}]}
      },{claim:true})
      return {state:'reported',code:null,reply:null,entries:[],changes:[]}
    }
  }
}})

// One request from the app, and what the journal then holds.
async function ask(script,launched=null){
  const launches=[]
  let turns=null
  const standIn=standInTurns(script,!!launched)
  const modules={'hub/engine-turns.js':{createTurns:deps=>turns=standIn.createTurns(deps)}}
  if(launched) modules['hub/engine-machine.js']=standInMachine(launched,launches)
  const world=await createWorld({fixture:forEngine('greeting','app'),modules})
  try{
    const surface=app({contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,faults:[]})
    const result=await answered(world.clock,
      surface.command({action:'luma.ask',input:{text:'Count the synthetic files.'},review:false,wait:limits.waitMs.usual}))
      .catch(error=>({thrown:error}))
    const {view}=world.parts.journal
    const rows=view.activity().filter(entry=>entry.kind==='usage').map(entry=>entry.row)
    return {result,rows,calls:turns.calls.map(id=>view.call(id)),
      launches:launches.map(launch=>view.launch(launch.operation))}
  }finally{ await world.close() }
}

test('a call with all five counts and a PRICE gives the amount worked out by hand, rounded up once, and cacheWrite stands in the row',async()=>{
  // input holds the cached and the written tokens, so 700,003 of it are priced as input:
  // 700,003 x 3 + 200,000 x 0.3 + 100,000 x 3.75 + 50,000 x 15 = 3,285,009 micro-units. reasoning is in output.
  const all=counts(1000003,200000,100000,50000,20000)
  const whole=await ask([{price:PRICE,usage:all}])
  assert.equal(whole.result.state,'done')
  assert.equal(whole.rows.length,1)
  assert.deepEqual(whole.rows[0].price,cost(3285009))
  assert.equal(whole.rows[0].cacheWrite,100000)
  assert.equal(whole.rows[0].reasoning,20000)
  // Four parts of 0.4 each are 1.6 and round up to 2 once. Rounding each part would give 4.
  const small={...PRICE,input:400000,cacheRead:400000,cacheWrite:400000,output:400000}
  const rounded=await ask([{price:small,usage:counts(3,1,1,1)}])
  assert.deepEqual(rounded.rows[0].price,cost(2))
})

test('an unknown input or output with a price, a count with no price, and a usage of source unknown give unpriced and never 0. An unknown cacheRead or cacheWrite costs the input price and stays unknown in the row',async()=>{
  const usage=counts(10,2,3,4)
  const unpriced=[
    ...['input','output'].map(name=>[PRICE,{...usage,[name]:'unknown'}]),
    ...['input','cacheRead','cacheWrite','output'].map(name=>[{...PRICE,[name]:null},usage]),
    [PRICE,{...usage,source:'unknown'}],
    ['unpriced',usage]
  ]
  for(const [price,given] of unpriced){
    const {rows}=await ask([{price,usage:given}])
    assert.equal(rows.length,1)
    assert.equal(rows[0].price,'unpriced',JSON.stringify([price,given]))
  }
  // By hand: 8 x 3 + 2 x 0.3 + 4 x 15 = 84.6, 7 x 3 + 3 x 3.75 + 4 x 15 = 92.25, and 10 x 3 + 4 x 15 = 90.
  const unknown=[
    [PRICE,{...usage,cacheWrite:'unknown'},85],
    [PRICE,{...usage,cacheRead:'unknown'},93],
    [{...PRICE,cacheRead:null,cacheWrite:null},{...usage,cacheRead:'unknown',cacheWrite:'unknown'},90]
  ]
  for(const [price,given,amount] of unknown){
    const {rows}=await ask([{price,usage:given}])
    assert.deepEqual(rows[0].price,cost(amount),JSON.stringify(given))
    assert.deepEqual([rows[0].cacheRead,rows[0].cacheWrite],[given.cacheRead,given.cacheWrite])
  }
})

test('a count of 0 needs no price, and more cached tokens than input are unpriced',async()=>{
  const free=await ask([{price:{...PRICE,cacheRead:null,cacheWrite:null},usage:counts(10,0,0,0)}])
  assert.deepEqual(free.rows[0].price,cost(30))
  const odd=await ask([{price:PRICE,usage:counts(3,2,2,1)}])
  assert.equal(odd.rows[0].price,'unpriced')
})

test('a turn of three calls, a retry and a provider run: each call once, and the sum of the rows is the sum of the calls',async()=>{
  const script=[
    {price:PRICE,usage:counts(1000,0,500,100)},
    {price:PRICE,usage:NONE,outcome:'refused'},
    {price:PRICE,usage:counts(2000,1500,0,200),attempt:2},
    {price:PRICE,usage:counts(100,0,0,10)}
  ]
  const {result,rows,calls,launches}=await ask(script,{price:PRICE,usage:counts(10000,8000,1000,400)})
  // A turn that handed over ends as its provider run does.
  assert.equal(result.state,'reported')
  assert.equal(launches.length,1)
  const each=[...calls.map(call=>call.call),launches[0].launch.operation]
  assert.deepEqual(rows.map(row=>row.call).sort(),[...each].sort())
  assert.equal(rows.find(row=>row.call===launches[0].launch.operation).kind,'provider')
  // By hand: 4,875 + unpriced + 4,950 + 450 for the calls, and 15,150 for the provider run.
  assert.deepEqual(each.map(id=>rows.find(row=>row.call===id).price),
    [cost(4875),'unpriced',cost(4950),cost(450),cost(15150)])
  assert.equal(rows.reduce((sum,row)=>sum+(row.price==='unpriced'?0:row.price.amount),0),25425)
  for(const name of ['input','cacheRead','cacheWrite','output']){
    const known=list=>list.reduce((sum,one)=>sum+(Number.isFinite(one[name])?one[name]:0),0)
    assert.equal(known(rows),known([...calls,...launches].map(one=>one.settled.usage)),name)
  }
})

test('a call and a launch whose usage has cost: price is that amount with source provider and basis reported, also where the route has no price and where a count is unknown',async()=>{
  const cases=[
    [PRICE,counts(10,2,3,4)],
    ['unpriced',counts(10,2,3,4)],
    [PRICE,counts('unknown',0,0,'unknown')],
    ['unpriced',NONE]
  ]
  for(const [price,usage] of cases){
    const given=await ask([{price,usage:{...usage,cost:own(1234)}}],{price,usage:{...usage,cost:own(0)}})
    const [call]=given.calls, [launch]=given.launches
    const priceOf=id=>given.rows.find(row=>row.call===id).price
    assert.deepEqual(priceOf(call.call),reported(1234,call.settled.at),JSON.stringify([price,usage]))
    assert.deepEqual(priceOf(launch.launch.operation),reported(0,launch.settled.at),JSON.stringify([price,usage]))
    assert.ok(given.rows.every(row=>!('cost' in row)))
  }
})

test('a usage without cost: price is the estimate with basis estimate, as before',async()=>{
  const usage=counts(10,0,0,1)
  const {rows}=await ask([{price:PRICE,usage}],{price:PRICE,usage})
  assert.deepEqual(rows.map(row=>row.price),[cost(45),cost(45)])
})

test('a cost of another currency, below 0 or no whole number is refused by the journal with its place. An entry without cost opens as before',async()=>{
  const clock={now:()=>5000,sleep:async()=>{}}
  const store=createStore({clock})
  const requester={kind:'coordinator',id:s1,account:'acct-1',machine:s1,grant:'none',origin:'none'}
  const head={epoch:1,workspace:'ws-1',account:'acct-1',requester,run:'run_1',step:0,operation:'op_1'}
  const usage=counts(1,0,0,1)
  const receipt={v:1,id:'rcpt_1',operation:'op_1',action:'tasks.run',version:1,target:{kind:'machine',id:s1,revision:null},
    digest:'d',run:'run_1',step:0,epoch:1,executor:{kind:'provider',machine:s1},attempt:1,outcome:'reported',
    proof:'reported_by_provider',revision:null,evidence:{kind:'report',ref:'text_1',sha:'s'},approver:null,requester,at:1}
  const entries={
    'call.settled':value=>({...head,type:'call.settled',call:'call_1',outcome:'answered',kept:false,usage:value,reply:null,
      partial:false}),
    'launch.settled':value=>({...head,type:'launch.settled',receipt,report:null,files:[],usage:value})
  }
  const journal=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  const write=entry=>journal.transact(()=>({entries:[entry],changes:[]}),{flush:true})
  const wrong=[
    [{currency:'EUR',amount:1},'currency'],[{currency:'USD',amount:-1},'amount'],[{currency:'USD',amount:1.5},'amount'],
    [{currency:'USD',amount:'1'},'amount'],[{currency:'USD'},'amount'],[{currency:'USD',amount:1,note:'x'},'note']
  ]
  for(const [type,entry] of Object.entries(entries)){
    for(const [given,field] of wrong)
      await assert.rejects(write(entry({...usage,cost:given})),
        {code:'invalid_entry',at:'entries.0.usage.cost.'+field},type+' '+field)
    await write(entry(usage))
    await write(entry({...usage,cost:own(7)}))
  }
  await journal.close()
  const again=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  assert.deepEqual(again.after('run_1',0).map(entry=>entry.usage.cost),[undefined,own(7),undefined,own(7)])
  assert.deepEqual(again.after('run_1',0)[0].usage,usage)
  await again.close()
})

// A turn that hands over to a machine, over the real parts. carry is what happens to it, and it answers the run.
async function handedOver(carry){
  const built=forEngine('draft-edit-in-words','app'), [first,second]=built.model
  first.use=[{name:'look_up',input:{kind:'context',query:'Release plan'}},{name:'look_up',input:{kind:'tool',id:'tasks.run'}}]
  second.use=[{name:'hand_over',input:{machine:s1,provider:'claude',goal:'Run the release checks.'}}]
  built.provider=forEngine('machine-run','app').provider
  const world=await createWorld({fixture:built}), signal=new AbortController().signal
  const owner={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const agent={...owner,via:'local',deviceClass:'hub',label:'atlas',proof:null}
  const call=(name,input,as=owner)=>answered(world.clock,
    world.contract[name]({channel:as,requester:world.stamp(as).requester,signal,input}))
  const view=()=>world.parts.journal.view
  let operation=null
  const run=()=>view().operation(operation).run
  const approve=async()=>{
    const card=view().waiting({run:run()})[0]
    if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]})
  }
  const pass=async(press=true,turns=150)=>{
    for(let turn=0;turn<turns;turn++){
      for(let tick=0;tick<20;tick++) await new Promise(resolve=>setImmediate(resolve))
      await world.clock.advance(100)
      if(press) await approve()
    }
  }
  try{
    const start=async as=>{
      const result=await call('start',{action:'luma.ask',input:{text:'Do what the release plan says.'},
        key:'6b8f0d3c-1111-4222-8333-000000000009',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
        review:false,tell:'client'},as==='agent'?agent:owner)
      operation=result.ids.operation
    }
    await carry({world,start,call:(name)=>call(name,{operation}),pass,view,run})
    const ended=view().run(run())
    return {state:ended.state,made:[...ended.calls,...ended.launches],
      rows:view().activity().filter(entry=>entry.kind==='usage').map(entry=>entry.row.call)}
  }finally{ await world.close() }
}

test('a continue that takes up a turn whose hand-over card had expired leaves one row for each call and the run',async()=>{
  const {state,made,rows}=await handedOver(async({world,start,call,pass,view,run})=>{
    await start('agent')
    // The turn's own start is pressed. The hand-over's card is left to run out.
    for(let turn=0;turn<100 && view().steps(run()).length<2;turn++) await pass(view().steps(run()).length<2,1)
    await world.clock.advance(100*24*3600*1000)
    await pass(false,20)
    assert.deepEqual(view().steps(run()).map(step=>step.reason),['expired','expired'])
    await call('continue')
    await pass()
  })
  assert.equal(state,'reported')
  assert.deepEqual([...rows].sort(),[...made].sort())
})

test('a reconcile that ends a turn which a restart cut off in its hand-over leaves one row for each call and the run',async()=>{
  const {state,made,rows}=await handedOver(async({world,start,call,pass,view,run})=>{
    let quiet=true
    const link=world.machines.link, send=link.send.bind(link)
    link.send=async(id,message,gone)=>{
      if(quiet && message.op==='lookup') throw new Error('no_reply')
      return send(id,message,gone)
    }
    await start('app')
    for(let turn=0;turn<300 && !view().run(run()).launches.length;turn++) await pass(true,1)
    await world.restart()
    await pass()
    assert.equal(view().run(run()).state,'unknown')
    quiet=false
    await call('reconcile')
    await pass()
  })
  assert.equal(state,'reported')
  assert.deepEqual([...rows].sort(),[...made].sort())
})

test('the prices of this test come through stand-ins of turns and machine (Contract D). An entry with no price and one with an unknown field: the first reads as unpriced, the second is refused',async()=>{
  const usage=counts(10,0,0,1)
  const without=await ask([{usage}],{usage})
  assert.equal(without.result.state,'reported')
  assert.equal(without.calls[0].price,'unpriced')
  assert.equal(without.launches[0].price,'unpriced')
  assert.deepEqual(without.rows.map(row=>row.price),['unpriced','unpriced'])
  const given=await ask([{price:PRICE,usage}],{price:PRICE,usage})
  assert.deepEqual([given.calls[0].price,given.launches[0].price],[PRICE,PRICE])

  const extra={...PRICE,note:'x'}
  const call=await ask([{price:extra,usage}])
  assert.equal(call.calls.length,1)
  assert.equal(call.calls[0],null,'the call with an unknown field is not in the journal')
  const launch=await ask([{price:PRICE,usage}],{price:extra,usage})
  assert.equal(launch.launches.length,0,'nothing was launched')
  assert.deepEqual(launch.rows.filter(row=>row.kind==='provider'),[])
})

test('a store written before this change opens, and its rows read with cacheWrite null',async()=>{
  const clock={now:()=>5000,sleep:async()=>{}}
  const store=createStore({clock})
  const requester={kind:'coordinator',id:s1,account:'acct-1',machine:s1,grant:'none',origin:'none'}
  const head=(seq,entry)=>({v:contractVersion,seq,at:seq,epoch:1,workspace:'ws-1',account:'acct-1',requester,
    run:'run_1',step:0,operation:'op_1',...entry})
  const row={requester,run:'run_1',call:'call_1',kind:'turn',input:1,cacheRead:0,output:1,reasoning:0,source:'provider',
    price:'unpriced'}
  store.open()
  await store.append({flush:true,changes:[],entries:[
    head(1,{type:'call.intended',call:'call_1',purpose:'turn',route:ROUTE,parts:{},transportBytes:1,restrictedTo:'none',
      caps:{calls:1,outputBytes:1,wallMs:1},attempt:1}),
    head(2,{type:'launch.intended',launch:{operation:'op_launch'},attempt:1,label:null}),
    head(3,{type:'activity',kind:'usage',row})
  ]})
  store.close()
  const journal=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  assert.deepEqual(journal.view.activity()[0].row,{...row,cacheWrite:null})
  assert.equal(journal.view.call('call_1').price,'unpriced')
  assert.equal(journal.view.launch('op_launch').price,'unpriced')
  await journal.close()
})

// How each case ended before this change: completed, endedBy and the outcomes of its receipts, as the app plays it.
const ENDED={
  greeting:'done','greeting-guidance':'done','greeting-local-only':'done','greeting-cancelled':'',
  'diagram-read':'done','diagram-read-two-fit':'done','diagram-read-in-words':'done done done',
  'diagram-read-two-fit-in-words':'done done done','draft-edit':'done done','draft-edit-stale':'done done done',
  'draft-edit-no-review':'done done','draft-edit-in-words':'done done done','lost-turn-reply':'done',
  'lost-turn-restart':'done','lost-save-reply':'done done','lost-commit-reply':'done done','machine-run':'reported',
  'machine-run-denied':'','machine-run-prompt-denied':'stopped','machine-run-prompt-expired':'stopped',
  'machine-run-card-expired':'','machine-run-lost-claim':'reported','machine-run-lost-packet':'reported',
  'machine-run-dropped-result':'reported','machine-run-restart':'reported','machine-run-bridge-draft':'done reported done',
  'machine-run-workflow':'done reported reported'
}

test('every case of the simulator keeps its outcome',{timeout:240000},async()=>{
  const ended={}
  for(const file of ['read','change','machine']){
    const {cases,side}=await import('./simulator/cases/'+file+'.js')
    for(const made of cases){
      const outcome=await side(made,{requester:'app'})
      assert.deepEqual([outcome.completed,outcome.endedBy],[true,'itself'],made.name)
      ended[made.name]=outcome.receipts.map(receipt=>receipt.outcome).join(' ')
    }
  }
  assert.deepEqual(ended,ENDED)
})

const LIMITS=['limit_reached','budget_reached','unpriced_route']
const OWNER={kind:'coordinator',id:s1,account:{id:'acct-1',standing:'owner'},origin:'none'}

// The app's own connection asks for a machine run, the owner presses, and the run's provider calls a tool over the
// bridge, where the admission bucket is full.
async function refusedOverBridge(){
  const built=structuredClone(forEngine('machine-run-bridge-draft','app'))
  built.faults=[]
  const limitsModule={createLimits(deps){
    const real=realLimits.createLimits(deps)
    return {...real,admit:(key,door)=>door==='bridge'?{ok:false,code:'limit_reached',retryAfter:1000}:real.admit(key,door)}
  }}
  const world=await createWorld({fixture:built,modules:{'hub/engine-limits.js':limitsModule}})
  const owner={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const agent={...owner,via:'local',deviceClass:'hub',label:'atlas',proof:null}
  const call=(name,input,as)=>answered(world.clock,
    world.contract[name]({channel:as,requester:world.stamp(as).requester,signal:new AbortController().signal,input}))
  try{
    const started=await call('start',{action:built.request.action,input:built.request.input,
      key:'6b8f0d3c-1111-4222-8333-00000000000b',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
      review:false,tell:'client'},agent)
    const {view}=world.parts.journal
    const found=()=>view.activity().filter(entry=>entry.kind==='refused' && entry.row.route==='bridge')
    for(let turn=0;turn<600 && !found().length;turn++){
      await new Promise(resolve=>setImmediate(resolve))
      await world.clock.advance(200)
      const card=view.waiting({run:started.ids.run})[0]
      if(card) await call('answer',{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]},owner)
    }
    return found().map(entry=>entry.row)
  }finally{ await world.close() }
}

test('a refusal of a connection by limit_reached, budget_reached or unpriced_route keeps its code in the refused row, over the bridge too. One by any other code, and one with no connection, has no field code',async()=>{
  const activity=createActivity({clock:{now:()=>5000},secret:Buffer.alloc(32,7)})
  const rowOf=(code,connection,door='local')=>activity.refused(null,{code,connection,door}).entries[0].row
  for(const code of LIMITS){
    const row=rowOf(code,'conn_a')
    assert.equal(row.code,code)
    const [listed]=activity.list({activity:()=>[{seq:1,at:5000,kind:'refused',row}]},OWNER)
    assert.equal(listed.code,code)
    assert.ok(!('code' in rowOf(code,'none')),code+' with no connection')
  }
  for(const code of ['paused','not_connected','invalid_input','busy'])
    assert.ok(!('code' in rowOf(code,'conn_a')),code)

  const rows=await refusedOverBridge()
  assert.ok(rows.length>0,'a call over the bridge was refused')
  assert.notEqual(rows[0].connection,'none')
  assert.equal(rows[0].code,'limit_reached')
})

test('the journal opens a refused row without code as before, and refuses a code that is none of the three, or one on a row of another kind, with its place',async()=>{
  const clock={now:()=>5000,sleep:async()=>{}}
  const store=createStore({clock})
  const requester={kind:'coordinator',id:s1,account:'acct-1',machine:s1,grant:'none',origin:'none'}
  const row={connection:'conn_a',action:'none',target:'none',state:'blocked',receipt:'none',route:'direct',count:1,
    address:null}
  const entry=(kind,given)=>({epoch:1,workspace:'ws-1',account:'acct-1',requester,run:null,step:0,operation:null,
    type:'activity',kind,row:given})
  const open=()=>openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  const journal=open()
  const write=given=>journal.transact(()=>({entries:[given],changes:[]}),{flush:true})
  for(const code of ['paused','not_connected','',null,7])
    await assert.rejects(write(entry('refused',{...row,code})),{code:'invalid_entry',at:'entries.0.row.code'},String(code))
  for(const kind of ['effect','read'])
    await assert.rejects(write(entry(kind,{...row,code:'limit_reached'})),{code:'invalid_entry',at:'entries.0.row.code'},kind)
  await write(entry('refused',row))
  for(const code of LIMITS) await write(entry('refused',{...row,code}))
  await journal.close()
  const again=open()
  const rows=again.view.activity().map(one=>one.row)
  assert.deepEqual(rows,[row,...LIMITS.map(code=>({...row,code}))])
  await again.close()
})
