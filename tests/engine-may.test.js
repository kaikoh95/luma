// What the engine says to a machine that is in the middle of a command, and how the step ends (step 3's change to
// Contract O). The world is the simulator's. The row and the machine are this test's own, and all of it is synthetic.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {machines} from './simulator/machines.js'
import {todayRows} from '../hub/action-rows-today.js'

const account=built=>built.accounts[0].id
// The channel of the app, or of the fixture's first connected agent: the world stamps the requester from it.
const channelOf=(built,as)=>({via:as==='agent'?'local':'app',account:built.accounts[0],constellation:built.constellation,
  workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:as==='agent'?'hub':'desktop',shares:0,
  label:as==='agent'?'atlas':null,handle:null,capability:null,peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:as==='agent'?null:'os-prompt'})

const act=todayRows.find(row=>row.id==='browser.act')
const word={type:'string',maxLength:64}
const pressRow={...act,id:'tabs.press',title:'Press in a tab',line:'Presses controls of one tab.',
  input:{type:'object',properties:{machine:word,tab:word},required:['machine','tab'],additionalProperties:false},
  freeText:[],family:'none',review:{connection:'press',owner:'none'},
  door:{local:'yes',paired:'yes',hosted:'yes'},exposure:{agent:'typed-tool',models:'all',reason:'A row of this test.'}}

const later=()=>{
  let resolve
  const promise=new Promise(done=>{ resolve=done })
  return {promise,resolve}
}
const settle=async()=>{ for(let i=0;i<20;i++) await new Promise(resolve=>setImmediate(resolve)) }

// The machine of the test: four inputs, each after may, and a pause after the second until the test lets it go on.
// forced answers yes for may. refuse makes 'do' answer that code and reserve nothing.
function testMachine({forced=false,refuse=null}={}){
  const made={sent:[],inputs:[],receipts:new Map(),half:later(),go:later(),done:later(),world:null,command:null,
    refusedWith:null}
  made.module={machines:(list,given)=>({...machines(list,given),link:{
    async send(to,message){
      made.sent.push({to,op:message.op})
      const body=message.body
      if(message.op==='do'){
        if(refuse) return {ok:false,code:refuse}
        made.command=body
        let stopped=false
        for(let input=1;input<=4;input++){
          const may=forced?{ok:true}:made.world.engine.may(body.operation)
          if(!may.ok){ stopped=true; made.refusedWith=may; break }
          made.inputs.push(input)
          if(input===2){ made.half.resolve(); await made.go.promise }
        }
        const receipt={v:body.v,id:body.receiptId,operation:body.operation,action:body.action,version:body.version,
          target:body.target,digest:body.digest,run:body.run,step:body.step,epoch:body.epoch,
          executor:{kind:'machine',machine:to},attempt:1,outcome:stopped?'stopped':'done',proof:'dispatched',
          revision:null,evidence:null,approver:body.approver,requester:body.requester,at:1}
        made.receipts.set(body.operation,receipt)
        made.done.resolve()
        return {ok:true,receipt}
      }
      if(message.op==='lookup'){
        const receipt=made.receipts.get(body.operation)
        if(receipt) return {ok:true,found:'receipt',value:receipt}
        return {ok:true,found:made.command?'running':'none',value:null}
      }
      if(message.op==='withdraw') return {ok:true,state:made.command?'too-late':'withdrawn'}
      return {ok:true}
    }
  }})}
  return made
}

async function world(options={}){
  const built=forEngine('greeting',options.as==='agent'?'agent':'app')
  const [,s1]=built.machines.map(machine=>machine.id)
  for(const connection of built.connections) connection.scopes.push({scope:'interactive:propose',targets:[s1],
    providers:'none',universes:'none',automations:'none',actions:['tabs.press']})
  const machine=testMachine(options)
  const w=await createWorld({fixture:built,modules:{'tests/simulator/machines.js':machine.module,
    'hub/action-rows-today.js':{todayRows:[...todayRows,pressRow]}}})
  machine.world=w
  let keys=0
  const call=(entry,as,input)=>{
    const given=channelOf(built,as)
    return w.engine[entry]({channel:given,requester:w.stamp(given).requester,input,signal:new AbortController().signal})
  }
  const entry=(name,operation,as='app')=>call(name,as,{operation,key:'key-000000000000000000000-e'+(++keys)})
  const {view}=w.parts.journal
  // Starts the command and, for a connection, presses its card. Resolves once two inputs are in.
  async function start(as=options.as??'app'){
    const started=call('start',as,{action:'tabs.press',input:{machine:s1,tab:'tab-1'},
      key:'key-000000000000000000000-s'+(++keys)})
    started.catch(()=>{})
    if(as==='agent'){
      const first=await started
      assert.equal(first.state,'waiting',JSON.stringify(first))
      const handoff=view.run(first.ids.run).handoffs.at(-1)
      answered(w.clock,call('answer','app',{handoff,digest:view.handoff(handoff).digest,decision:'approve',choice:null,
        text:null,shown:[]})).catch(()=>{})
    }
    await Promise.race([machine.half.promise,started.then(result=>{
      if(as!=='agent') throw new Error('ended before two inputs: '+JSON.stringify(result))
      return machine.half.promise
    })])
    const operation=machine.command.operation
    return {operation,run:machine.command.run}
  }
  // Lets the machine go on and waits until the step has ended.
  async function finish({run}){
    machine.go.resolve()
    await machine.done.promise
    await settle()
    const running=view.run(run), step=w.parts.journal.view.steps(run)[0]
    return {run:running.state,step:step.state,reason:step.reason}
  }
  return {w,machine,built,s1,entry,call,start,finish,view:()=>w.parts.journal.view,
    length:()=>w.parts.journal.view.seq}
}

async function change(t,op,given={}){
  const id=t.built.connections[0].id
  await t.w.parts.journal.transact(view=>{
    const answer=t.w.parts.access.change(view,{op,id,record:null,by:'owner',reason:null,confirmed:null,...given})
    assert.equal(answer.ok,true,JSON.stringify(answer))
    const head={epoch:t.built.epoch,workspace:t.built.workspaces[0].id,account:account(t.built),
      requester:{kind:'coordinator',id:t.built.coordinator,account:account(t.built),machine:t.built.coordinator,
        grant:'none',origin:'none'},run:null,step:null,operation:null}
    return {entries:answer.entries.map(entry=>({...head,...entry}))}
  },{flush:true,lane:'owner'})
}
const narrow=async(t,edit)=>{
  const record=t.view().connection(t.built.connections[0].id)
  await change(t,'narrow',{record:{...record,scopes:record.scopes.map(edit).filter(Boolean)}})
}
const revoke=(to)=>t=>t.w.authority.revoke({id:'rev-'+to,connection:t.built.connections[0].id,to,reason:'owner'})

test('a command for a tab goes to the machine that its input names, and lookup and withdraw go there too',async()=>{
  const sent=await world()
  const started=await sent.start()
  assert.deepEqual(sent.machine.sent,[{to:sent.s1,op:'do'}])
  assert.equal(sent.view().intents(started.operation)[0].body.executor.machine,sent.s1)
  await sent.finish(started)
  await sent.w.close()

  const refused=await world({refuse:'not_found'})
  await refused.call('start','app',{action:'tabs.press',input:{machine:refused.s1,tab:'tab-1'},
    key:'key-000000000000000000000-r'})
  assert.deepEqual(refused.machine.sent,[{to:refused.s1,op:'do'},{to:refused.s1,op:'withdraw'}])
  await refused.w.close()

  const restarted=await world()
  await restarted.start()
  restarted.machine.sent.length=0
  await restarted.w.restart()
  assert.deepEqual(restarted.machine.sent,[{to:restarted.s1,op:'lookup'}])
  await restarted.w.close()
})

// Each cause, as the test's own machine sees it between the second input and the third.
const causes={
  'a stop':{cause:(t,c)=>t.entry('stop',c.operation),no:['stopped',null],end:['stopped','stopped',null]},
  'an end that is only pending':{as:'agent',cause:revoke('ended'),no:['blocked','ended'],end:['blocked','blocked','ended']},
  'a pause of the connection':{as:'agent',cause:t=>change(t,'pause'),no:['blocked','paused'],end:['blocked','blocked','paused']},
  // A suspension that is not a sign-out has the code of a pause.
  'a suspension of the connection':{as:'agent',cause:t=>change(t,'suspend',{by:'machine'}),
    no:['blocked','paused'],end:['blocked','blocked','paused']},
  'a new epoch':{cause:t=>t.w.authority.raise(),no:['unavailable','coordinator_offline'],
    end:['unavailable','unavailable','coordinator_offline']},
  'a grant that lost the machine':{as:'agent',cause:t=>narrow(t,held=>held.scope==='interactive:propose'
    ?{...held,targets:[]}:held),no:['blocked','target_not_granted'],end:['blocked','blocked','target_not_granted']},
  'a grant that lost the action':{as:'agent',cause:t=>narrow(t,held=>held.scope==='interactive:propose'?null:held),
    no:['blocked','scope_needed'],end:['blocked','blocked','scope_needed']}
}

test('may says yes while the command runs, and no after a stop, after an end that is only pending, after a pause or suspension of the connection, after a new epoch and after the grant lost the machine or the action',async diagnostics=>{
  for(const [name,{as,cause,no}] of Object.entries(causes)){
    const t=await world({as})
    const c=await t.start()
    assert.deepEqual(t.w.engine.may(c.operation),{ok:true},name)
    await cause(t,c)
    assert.deepEqual(t.w.engine.may(c.operation),{ok:false,state:no[0],code:no[1]},name)
    await t.finish(c)
    assert.equal(t.machine.inputs.length,2,name+': inputs')
    diagnostics.diagnostic(name+': '+t.machine.inputs.length+' of 4 inputs')
    await t.w.close()
  }
})

test('with may forced to yes the same causes leave the machine to land every input',async diagnostics=>{
  for(const [name,{as,cause}] of Object.entries(causes)){
    const t=await world({as,forced:true})
    const c=await t.start()
    await cause(t,c)
    await t.finish(c)
    assert.equal(t.machine.inputs.length,4,name+': inputs')
    diagnostics.diagnostic(name+', may forced to yes: '+t.machine.inputs.length+' of 4 inputs')
    await t.w.close()
  }
})

test('may says no after close',async()=>{
  const t=await world()
  const c=await t.start()
  t.w.engine.close()
  assert.deepEqual(t.w.engine.may(c.operation),{ok:false,state:'unavailable',code:'coordinator_offline'})
  t.machine.go.resolve()
})

test('a pause of the run does not end a command that has begun',async()=>{
  const t=await world()
  const c=await t.start()
  await t.entry('pause',c.operation)
  assert.deepEqual(t.w.engine.may(c.operation),{ok:true})
  const ended=await t.finish(c)
  assert.equal(t.machine.inputs.length,4)
  assert.equal(ended.step,'done')
  await t.w.close()
})

test('may writes nothing: the journal has the same length before and after',async()=>{
  const t=await world({as:'agent'})
  const c=await t.start()
  revoke('ended')(t)
  const before=t.length()
  t.w.engine.may(c.operation)
  t.w.engine.may('op_unknown')
  await settle()
  assert.equal(t.length(),before)
  t.machine.go.resolve()
  await settle()
  await t.w.close()
})

test('may of an unknown or a settled operation is a no',async()=>{
  const no={ok:false,state:'blocked',code:'not_found'}
  const t=await world()
  assert.deepEqual(t.w.engine.may('op_unknown'),no)
  assert.deepEqual(t.w.engine.may(undefined),no)
  const c=await t.start()
  await t.finish(c)
  assert.deepEqual(t.w.engine.may(c.operation),no)
  await t.w.close()
})

test('a stopped receipt gives stopped after a stop, blocked with ended after an end, and unavailable with coordinator_offline after a new epoch',async()=>{
  for(const [name,{as,cause,end}] of Object.entries(causes).filter(([,one])=>one.end)){
    const t=await world({as})
    const c=await t.start()
    await cause(t,c)
    assert.deepEqual(await t.finish(c),{run:end[0],step:end[1],reason:end[2]},name)
    await t.w.close()
  }
})

test('a refused do is withdrawn and ends blocked with the machine\'s own code',async()=>{
  for(const code of ['not_found','stale_revision','unsupported']){
    const t=await world({refuse:code})
    const result=await t.call('start','app',{action:'tabs.press',input:{machine:t.s1,tab:'tab-1'},
      key:'key-000000000000000000000-r'})
    assert.equal(result.state,'blocked',code)
    const [step]=t.view().steps(result.ids.run)
    assert.deepEqual([step.state,step.reason],['blocked',code])
    assert.ok(t.w.parts.journal.after(result.ids.run,0).some(entry=>entry.type==='withdrawn' && entry.reason===code))
    assert.equal(t.machine.inputs.length,0)
    await t.w.close()
  }
})

test('a continue of such a run sends nothing again',async()=>{
  const refused=await world({refuse:'stale_revision'})
  const result=await refused.call('start','app',{action:'tabs.press',input:{machine:refused.s1,tab:'tab-1'},
    key:'key-000000000000000000000-r'})
  refused.machine.sent.length=0
  await refused.entry('continue',result.ids.operation)
  await settle()
  assert.deepEqual(refused.machine.sent,[])
  await refused.w.close()

  const ended=await world({as:'agent'})
  const c=await ended.start()
  await change(ended,'pause')
  await ended.finish(c)
  await change(ended,'resume',{confirmed:{owner:true}})
  ended.machine.sent.length=0
  await ended.entry('continue',c.operation)
  await settle()
  assert.deepEqual(ended.machine.sent,[])
  await ended.w.close()
})

test('a restart while the command runs makes it unknown and recover does not reject, and a later reconcile settles it from the receipt',async()=>{
  const t=await world()
  const c=await t.start()
  await t.w.restart()
  assert.equal(t.view().run(c.run).state,'unknown')
  // The machine goes on by itself: the restarted coordinator still answers it for the open intent.
  t.machine.go.resolve()
  await t.machine.done.promise
  const result=await t.entry('reconcile',c.operation)
  assert.equal(result.state,'done')
  assert.equal(t.view().run(c.run).state,'done')
  assert.deepEqual(t.machine.sent.map(one=>one.op),['do','lookup','lookup'])
  await t.w.close()
})

test('a stopped receipt that a reconcile brings to a step at unknown after a new epoch ends it blocked with coordinator_offline',async()=>{
  const t=await world()
  const c=await t.start()
  await t.w.restart()
  assert.equal(t.view().steps(c.run)[0].state,'unknown')
  t.w.authority.raise()
  t.machine.go.resolve()
  await t.machine.done.promise
  assert.equal(t.machine.inputs.length,2)
  await t.entry('reconcile',c.operation)
  const [step]=t.view().steps(c.run), run=t.view().run(c.run)
  assert.deepEqual([step.state,step.reason,run.state,run.reason],
    ['blocked','coordinator_offline','blocked','coordinator_offline'])
  await t.w.close()
})

test('a stopped receipt that a reconcile brings after the grant lost the machine or the action ends blocked with the code of the gate',async()=>{
  for(const name of ['a grant that lost the machine','a grant that lost the action']){
    const {cause,no}=causes[name]
    const t=await world({as:'agent'})
    const c=await t.start()
    await t.w.restart()
    await cause(t,c)
    t.machine.go.resolve()
    await t.machine.done.promise
    assert.equal(t.machine.inputs.length,2,name)
    await t.entry('reconcile',c.operation)
    const [step]=t.view().steps(c.run), run=t.view().run(c.run)
    assert.deepEqual([step.state,step.reason,run.state,run.reason],['blocked',no[1],'blocked',no[1]],name)
    await t.w.close()
  }
})
