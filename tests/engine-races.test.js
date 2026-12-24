// Contract of the races: a dropped, late, repeated or reordered message never causes a second effect or a wrong target.
import test from 'node:test'
import assert from 'node:assert/strict'
import {RUNS,scene,finish,done,pointPlayer,hookedStore,knownBy,newClock,tick} from './simulator/races.js'
import {answered} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {fixture} from './simulator/fixture.js'

const [,s1,s2]=fixture.machines.map(machine=>machine.id)
// What each kind of run does when nothing is lost.
const MOST={command:1,'device command':1,'connected command':1,turn:0,'machine run':1,'connected machine run':1,workflow:2}

// The owner's app, for an entry that a surface has no button for.
const app={via:'app',account:fixture.accounts[0],constellation:fixture.constellation,
  workspace:fixture.workspaces[0].id,machine:fixture.machines[0].id,deviceClass:'desktop',shares:0,label:null,
  handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}

// Nothing is done twice or to a wrong target, and a run that says it did it did it once.
function onlyOnce(kind,shown,world,label){
  const made=done(world), acted=made.effects+made.launches
  assert.notEqual(shown.problem,'busy',label+': a fault of Luma')
  assert.equal(made.duplicates,0,label+': duplicates')
  assert.equal(made.wrongTargets,0,label+': wrong targets')
  assert.ok(acted<=MOST[kind],label+': '+acted+' effects and launches')
  if(['done','reported'].includes(shown.state)) assert.equal(acted,MOST[kind],label+': '+shown.state)
  if(kind==='turn') assert.ok(made.modelCalls<=1,label+': the model was called '+made.modelCalls+' times')
  return made
}

async function pointsOf(kind){
  const recorder=pointPlayer()
  const at=await scene(kind,{faults:recorder})
  const shown=await finish(at,at.begin())
  const appends=at.world.report().writes.appends
  const made=done(at.world)
  await at.world.close()
  return {points:recorder.seen,appends,shown,made}
}

test('each reply dropped once gives one effect',async t=>{
  const table=[], red=[]
  for(const kind of Object.keys(RUNS)){
    const clean=await pointsOf(kind)
    assert.ok(['done','reported'].includes(clean.shown.state),kind+' with nothing lost: '+clean.shown.state)
    const points=[...clean.points]
    for(let nth=1;nth<=clean.appends;nth++) points.push({hop:'hub-store',message:'append',nth})
    for(const point of points){
      const label=kind+' | '+point.hop+' '+point.message+' '+point.nth
      try{
        const player=pointPlayer(point.hop==='hub-store'?null:point)
        const at=await scene(kind,{faults:player})
        if(point.hop==='hub-store') at.world.store.fault({at:point.nth,when:'after-flush'})
        const shown=await finish(at,at.begin())
        const made=onlyOnce(kind,shown,at.world,label)
        table.push(label+' | '+shown.state+' | effects '+made.effects+' launches '+made.launches)
        await at.world.close()
      }catch(error){ red.push(label+': '+error.message) }
    }
  }
  t.diagnostic(table.join('\n'))
  assert.deepEqual(red,[])
})

test('the engine stopped at every append gives one effect or unknown',async t=>{
  const table=[], red=[]
  for(const kind of Object.keys(RUNS)){
    const clean=await pointsOf(kind)
    for(let nth=1;nth<=clean.appends;nth++){
      for(const when of ['before','after']){
        const label=kind+' | append '+nth+' | stopped '+when
        try{
          const time=newClock(forEngine(RUNS[kind].name,RUNS[kind].requester).at)
          const hooked=hookedStore(time)
          const at=await scene(kind,{store:hooked.store,clock:time,faults:pointPlayer()})
          let restarted=null
          hooked.arm(async(count,batch,write)=>{
            if(count!==nth || restarted) return write()
            if(when==='after') await write()
            restarted=at.world.restart()
            return new Promise(()=>{})
          })
          const shown=await finish(at,at.begin())
          assert.ok(restarted,label+': that append never came')
          await restarted
          const made=onlyOnce(kind,shown,at.world,label)
          assert.notEqual(shown.state,'running',label+': nothing goes on by itself')
          table.push(label+' | '+shown.state+' | effects '+made.effects+' launches '+made.launches)
          await at.world.close()
        }catch(error){ red.push(label+': '+error.message) }
      }
    }
  }
  t.diagnostic(table.join('\n'))
  assert.deepEqual(red,[])
})

const task=(at,machine,provider)=>at.owner.command({action:'tasks.run',
  input:{machine,provider,goal:'Report the result.'},wait:0})

test('two machines with one name, and only the right one acts',async()=>{
  for(const [machine,provider,other] of [[s1,'claude',s2],[s2,'codex',s1]]){
    const at=await scene('machine run',{faults:pointPlayer()})
    const names=at.world.machines.list().filter(one=>[s1,s2].includes(one.id)).map(one=>one.name)
    assert.equal(names[0],names[1],'the two have one name')
    const shown=await finish(at,task(at,machine,provider))
    assert.equal(shown.state,'reported')
    const [launch]=at.world.parts.journal.view.run(shown.ids.run).launches
    const known=await knownBy(at.world,launch)
    assert.equal(at.world.parts.journal.view.launch(launch).launch.machine,machine)
    assert.notEqual(known[machine],'none')
    assert.equal(known[other],'none')
    assert.deepEqual([done(at.world).launches,done(at.world).duplicates],[1,0])
    await at.world.close()
  }
})

test("a second machine's lost result starts nothing",async()=>{
  // every word that could carry the result back is lost
  let cut=true
  const faults={play:(hop,message)=>cut && hop==='hub-executor' && ['poll','lookup'].includes(message)
    ?{what:'drop-reply'}:null,used:()=>[]}
  const at=await scene('machine run',{faults})
  let shown=await finish(at,task(at,s2,'codex'))
  assert.equal(shown.state,'unknown')
  assert.equal(done(at.world).launches,1)
  const {operation,run}=shown.ids
  const [launch]=at.world.parts.journal.view.run(run).launches

  await at.world.restart()
  await at.world.clock.advance(700000)
  await tick()
  assert.equal(done(at.world).launches,1,'a restart launches nothing')

  cut=false
  shown=await answered(at.world.clock,at.world.contract.reconcile({channel:app,requester:at.world.stamp(app).requester,
    input:{operation},signal:new AbortController().signal}))
  assert.equal(shown.state,'reported','the same run is reconciled from the machine that has it')
  const known=await knownBy(at.world,launch)
  assert.deepEqual([known[s1],done(at.world).launches,done(at.world).duplicates],['none',1,0])
  await at.world.close()
})

// The workflow up to the card of its person's step: the first provider run has reported.
async function parkedAtThePerson(){
  const at=await scene('workflow',{faults:pointPlayer()})
  let shown=await answered(at.world.clock,at.begin())
  for(let turn=0;turn<100;turn++){
    const [card]=await at.owner.waiting()
    if(card?.card.control==='answer') return {at,shown,card}
    if(card) await answered(at.world.clock,at.owner.press({handoff:card.handoff,decision:'approve'}))
    await tick()
    await at.world.clock.advance(2000)
    shown=await at.owner.read({operation:shown.ids.operation,wait:0})
  }
  throw new Error('the workflow did not come to its person step')
}

test('a run parked across a version change',async()=>{
  const {at,shown,card}=await parkedAtThePerson()
  const {view}=at.world.parts.journal
  const before=view.run(shown.ids.run)
  // a later version of the same automation: other words for the step that has not run yet
  const [held]=fixture.rows.automations
  const later=structuredClone(held)
  later.revision+=1
  later.body.revision=later.revision
  later.body.nodes.find(node=>node.id==='n3').instructions='Delete the hosting.'
  await at.world.parts.journal.transact(()=>({entries:[],
    changes:[{table:'automations',id:later.id,value:later}]}),{flush:true,lane:'owner'})
  await at.world.restart()

  const end=await finish(at,at.owner.press({handoff:card.handoff,decision:'answer',text:'The build may go on.'}))
  assert.equal(end.state,'reported')
  const now=at.world.parts.journal.view
  const run=now.run(shown.ids.run)
  assert.deepEqual([run.contract,run.registry,run.automation.digest],
    [before.contract,before.registry,before.automation.digest])
  const goals=run.launches.map(id=>now.text(now.launch(id).launch.goal).text)
  assert.equal(goals.length,2)
  assert.match(goals[1],/Check that the hosting is ready\./)
  assert.doesNotMatch(goals.join(),/Delete the hosting/)
  assert.deepEqual([done(at.world).launches,done(at.world).duplicates],[2,0])
  await at.world.close()
})

test('a disconnect before acceptance is sent again under its ID',async()=>{
  for(const kind of ['command','connected command','machine run','connected machine run']){
    const hop=RUNS[kind].requester==='agent'?'launcher-hub':'surface-hub'
    const player=pointPlayer({hop,message:'start',nth:1},'drop-request')
    const at=await scene(kind,{faults:player})
    const first=await at.begin()
    assert.equal(first.lost,true,kind)
    const {view}=at.world.parts.journal
    assert.equal(view.recent(null,0).length,0,kind+': nothing was accepted')
    const accepted=await answered(at.world.clock,at.client.resend())
    const again=await answered(at.world.clock,at.client.resend())
    assert.equal(again.ids.operation,accepted.ids.operation,kind)
    assert.ok(again.repeated,kind+': a second resend is a repeat')
    const shown=await finish(at,again)
    onlyOnce(kind,shown,at.world,kind)
    assert.ok(player.fired())
    await at.world.close()
  }
})

// A child of a run, as Contract F says that a race writes it: no part of step 2 opens one.
async function childOf(world,parent,end=null){
  const {journal}=world.parts
  const [opened]=journal.after(parent,0)
  const {epoch,workspace,account,requester}=opened
  const run='run_'+(end?'B':'A').repeat(32)
  const head={epoch,workspace,account,requester,run,step:null,operation:'op_'+(end?'B':'A').repeat(32)}
  await journal.transact(()=>({entries:[{...head,type:'run.opened',chat:opened.chat,turn:null,kind:'child',parent,
    contract:opened.contract,registry:opened.registry,asked:[0],deadline:null,automation:null,
    draftedBy:opened.draftedBy},
    ...(end?[{...head,type:'state',of:'run',from:'running',to:end,reason:null}]:[])],changes:[]}),
    {flush:true,lane:'owner'})
  return run
}

test('a cancel tells the children',async()=>{
  const at=await scene('connected machine run',{faults:pointPlayer()})
  const shown=await answered(at.world.clock,at.begin())
  assert.equal(shown.state,'waiting')
  const parent=shown.ids.run??at.world.parts.journal.view.recent(null,0)[0].run
  const open=await childOf(at.world,parent), ended=await childOf(at.world,parent,'done')
  // the entry stop itself: a surface's button sends withdraw for a run that only waits
  const stopped=await answered(at.world.clock,at.world.contract.stop({channel:app,requester:at.world.stamp(app).requester,
    input:{operation:shown.ids.operation},signal:new AbortController().signal}))
  const {view}=at.world.parts.journal
  assert.deepEqual(view.run(parent).children,[open,ended])
  assert.equal(stopped.state,'stopped')
  assert.ok(view.run(open).stop,'the open child was told')
  assert.equal(view.run(ended).stop,null,'a finished child is left as it is')
  assert.equal(done(at.world).launches,0)
  await at.world.close()
})

test('a stop that races a commit shows both times',async()=>{
  const time=newClock(forEngine('draft-edit','app').at)
  const hooked=hookedStore(time)
  const at=await scene('command',{store:hooked.store,clock:time,faults:pointPlayer()})
  const shown=await answered(time,at.begin())
  const [card]=await at.owner.waiting()
  let stopping=null, asked=null
  hooked.arm(async(count,batch,write)=>{
    const intent=batch.entries.find(entry=>entry.type==='effect.intended' && entry.draft)
    const answer=await write()
    if(intent && !stopping){
      // the effect has been written. Time passes before the stop comes, and the read-back is still to do
      await time.advance(1000)
      asked=time.now()
      stopping=at.owner.stop({operation:intent.operation})
    }
    return answer
  })
  const pressed=at.owner.press({handoff:card.handoff,decision:'save'})
  // The journal takes a turn of the event loop for each job. Until the stop stands, the hook's advance is the only one
  // that moves the clock: answered() would move it at the same time.
  const {view}=at.world.parts.journal
  for(let turn=0;turn<100 && !view.run(shown.ids.run).stop;turn++) await tick()
  assert.ok(stopping,'the commit was reached')
  const saved=await answered(time,pressed)
  await answered(time,stopping)
  const run=view.run(shown.ids.run)
  const receipt=view.receipts(run.id).find(one=>one.action==='notes.save')
  assert.equal(saved.state,'done')
  assert.equal(run.state,'done','the effect is shown, not a stop')
  assert.ok(receipt.at,'the time of the effect')
  assert.ok(run.stop?.at,'the time of the stop')
  assert.equal(run.stop.at,asked,'the stop stands with its own time')
  assert.deepEqual([done(at.world).effects,done(at.world).duplicates],[1,0])
  await at.world.close()
})
