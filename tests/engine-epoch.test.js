// A repeat and a decline over a coordinator change (Contract O line 7 and Contract W, step 4). The real engine
// and gate over the simulator's world. authority.raise() is the change of coordinator.
import test from 'node:test'
import assert from 'node:assert/strict'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'

const signal=()=>new AbortController().signal
let keys=0
const newKey=()=>'6b8f0d3c-3333-4333-8333-'+String(++keys).padStart(12,'0')

async function setup(name,as,edit=()=>{}){
  const built=structuredClone(forEngine(name,as))
  edit(built)
  const world=await createWorld({fixture:built})
  const channel=over=>({account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,...over})
  const owner=channel({via:'app',deviceClass:'desktop',proof:'os-prompt'})
  const agent=channel({via:'local',deviceClass:'hub',label:'atlas',proof:null})
  const by=as==='agent'?agent:owner
  const phone=channel({via:'device',deviceClass:'phone',machine:'99999999-9999-4999-8999-999999999999',proof:null})
  const call=(from,entry,input)=>world.contract[entry]({channel:from,requester:world.stamp(from).requester,input,
    signal:signal()})
  const view=()=>world.parts.journal.view
  // The same input and key give the same call, so asking twice is a repeat.
  const request={action:built.request.action,input:built.request.input,key:newKey(),separateFrom:null,wait:20,base:null,
    deadline:null,minted:false,review:false,tell:'client'}
  const send=(extra={})=>answered(world.clock,call(by,'start',{...request,...extra}))
  const press=(handoff,decision)=>{
    const held=view().handoff(handoff)
    const shown=(JSON.parse(view().text(held.card).text).files??[]).map(file=>file.sha)
    return answered(world.clock,call(owner,'answer',{handoff,digest:held.digest,decision,choice:null,text:null,shown}))
  }
  const run=async(ms=30000)=>{
    for(let moved=0;moved<ms;moved+=500){
      await new Promise(resolve=>setImmediate(resolve))
      await world.clock.advance(500)
    }
  }
  // What has run and what was asked of a person.
  const done=()=>{
    const {effects,launches,cards,modelCalls}=world.report()
    return {effects,launches,cards,modelCalls}
  }
  // A new request of one of the owner's surfaces, with a key of its own.
  const ask=(from,action,input,extra={})=>answered(world.clock,call(from,'start',{...request,action,input,key:newKey(),
    ...extra}))
  const inspect=(from,operation)=>call(from,'inspect',{operation,wait:0,cursor:null,includeText:true})
  return {built,world,send,press,run,view,done,ask,inspect,owner,agent,phone,call,request}
}

const openCard=at=>at.view().waiting({})[0]

test('a finished command, a finished greeting and a run at unknown each answer the same key with the same operation and repeated after raise(). Nothing runs and no card is raised',async()=>{
  const cases=[
    {name:'draft-edit',as:'agent',state:'done'},
    {name:'greeting',as:'app',state:'done'},
    // The machine and then the coordinator restart under a provider that never reported: nothing proves the outcome.
    {name:'machine-run',as:'app',state:'unknown',edit:built=>{
      built.provider=[{for:{case:'machine-run',nth:1},events:[],keeps:false,outcome:'reported'}]
    },cut:async at=>{
      at.world.machines.restart(at.built.request.input.machine)
      await at.world.restart()
    }}
  ]
  for(const {name,as,state,edit,cut} of cases){
    const at=await setup(name,as,edit)
    try{
      let first=await at.send()
      if(cut){ await cut(at); await at.run(); first=await at.send() }
      assert.equal(first.state,state,name+' '+JSON.stringify(first))
      const before=at.done()
      at.world.authority.raise()
      const again=await at.send()
      assert.equal(again.problem,first.problem,name)
      assert.equal(again.state,state,name)
      assert.equal(again.ids.operation,first.ids.operation,name)
      assert.equal(again.ids.receipt,first.ids.receipt,name)
      assert.ok(again.repeated,name)
      assert.deepEqual(at.done(),before,name)
    }finally{ await at.world.close() }
  }
})

test('a repeat by a connection that was ended or paused meanwhile gives its code and no result',async()=>{
  for(const [to,code] of [['ended','ended'],['paused','paused']]){
    const at=await setup('draft-edit','agent')
    try{
      const first=await at.send()
      assert.equal(first.state,'done',to)
      at.world.authority.raise()
      at.world.authority.revoke({id:'rev_'+to,connection:at.built.connections[0].id,to,reason:null})
      const again=await at.send()
      assert.deepEqual({problem:again.problem,data:again.data,receipt:again.ids.receipt??null},
        {problem:code,data:[],receipt:null},to)
    }finally{ await at.world.close() }
  }
})

test('a decline and a Discard after raise() are stored and the presser hears done or denied, not coordinator_offline',
  async()=>{
    for(const {name,decision,state} of [{name:'machine-run',decision:'decline',state:'denied'},
      {name:'draft-edit',decision:'discard',state:'done'}]){
      const at=await setup(name,'agent')
      try{
        await at.send()
        const card=openCard(at)
        assert.ok(card,name)
        at.world.authority.raise()
        const heard=await at.press(card.id,decision)
        assert.equal(heard.problem===null || heard.problem==='declined',true,name+' '+heard.problem)
        assert.equal(heard.state,state,name)
        assert.equal(at.view().handoff(card.id).state,'answered',name)
        // A second press of the same card hears the same.
        const again=await at.press(card.id,decision)
        assert.deepEqual([again.state,again.problem],[heard.state,heard.problem],name)
      }finally{ await at.world.close() }
    }
  })

test('a Save after raise() is still refused with coordinator_offline',async()=>{
  const at=await setup('draft-edit','agent')
  try{
    await at.send()
    const card=openCard(at)
    at.world.authority.raise()
    const refused=await at.press(card.id,'save')
    assert.equal(refused.problem,'coordinator_offline')
    assert.equal(at.view().handoff(card.id).state,'open')
  }finally{ await at.world.close() }
})

const draftOf=result=>'draft_'+result.ids.operation.slice(3)

test("a paired phone that repeats a Save of the owner's own open draft hears waiting with the card, and of a saved one its receipt",
  async()=>{
    const at=await setup('draft-edit','app')
    try{
      const made=await at.send({review:true})
      assert.equal(made.state,'waiting')
      at.world.authority.raise()
      const heard=await at.ask(at.phone,'notes.save',{draft:draftOf(made)})
      assert.deepEqual([heard.state,heard.problem,heard.ids.operation,heard.waiting.handoff],
        ['waiting',null,made.ids.operation,made.waiting.handoff])
      assert.ok(heard.repeated)
    }finally{ await at.world.close() }
    const saved=await setup('draft-edit','app')
    try{
      const made=await saved.send({review:true})
      const commit=await saved.press(made.waiting.handoff,'save')
      assert.equal(commit.state,'done')
      const heard=await saved.ask(saved.phone,'notes.save',{draft:draftOf(made)})
      assert.deepEqual([heard.state,heard.problem,heard.ids.receipt],['done',null,commit.ids.receipt])
    }finally{ await saved.world.close() }
  })

// A notes_save waits only for a connection's draft, which the data rule hides from a device at 'admit'.
test("a paired phone is not given the notes_save that waits on a connection's draft",async()=>{
  const at=await setup('draft-edit','agent')
  try{
    const made=await at.send()
    const waiting=await at.ask(at.agent,'notes.save',{draft:draftOf(made)})
    assert.equal(waiting.state,'waiting')
    const heard=await at.ask(at.phone,'notes.save',{draft:draftOf(made)})
    assert.deepEqual([heard.problem,heard.ids.operation,heard.data],['not_found',null,[]])
  }finally{ await at.world.close() }
})

test('a paired phone still reaches no operation of another actor that admit did not give it',async()=>{
  const at=await setup('draft-edit','app')
  try{
    const made=await at.send({review:true})
    const heard=await at.inspect(at.phone,made.ids.operation)
    assert.equal(heard.problem,'not_found')
  }finally{ await at.world.close() }
})

test('a revocation that lands while a repeat waits on a running operation is heard after the wait',async()=>{
  const at=await setup('machine-run','agent',built=>{
    built.provider=[{for:{case:'machine-run',nth:1},keeps:true,outcome:'reported',
      events:[{type:'report',afterMs:200000,text:'sealed-report-7',outcome:'reported',files:[]}]}]
  })
  try{
    const first=await at.send({wait:0})
    await at.press(first.waiting.handoff,'approve')
    let heard=null
    const repeat=at.call(at.agent,'start',{...at.request,wait:20}).then(result=>heard=result)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(heard,null,'the repeat waits')
    at.world.authority.revoke({id:'rev_1',connection:at.built.connections[0].id,to:'ended',reason:null})
    await at.run()
    await repeat
    assert.deepEqual({problem:heard.problem,data:heard.data},{problem:'ended',data:[]})
  }finally{ await at.world.close() }
})
