// A turn whose use ends unknown, over the simulator's world: the real engine, gate and turns part. The model and the
// machines are scripted, and so is what is lost. The repeats at the end replace turns.run alone with a script.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {products} from './simulator/products.js'
import {createTurns} from '../hub/engine-turns.js'

const channelOf=(built,requester)=>({
  via:requester==='agent'?'local':requester,account:built.accounts[0],constellation:built.constellation,
  workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:requester==='agent'?'hub':'desktop',shares:0,
  label:requester==='agent'?'atlas':null,handle:null,capability:null,peer:{pid:4242,path:'/synthetic'},insideRun:false,
  proof:requester==='app'?'os-prompt':null})

// The case's world with these model uses, one reply each, and one more reply that nothing may ever ask for.
function scripted(name,uses,requester='app'){
  const built=forEngine(name,requester)
  const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}
  built.model=[...uses,[]].map((use,i)=>({for:{purpose:'reasoning-only',case:name,nth:i+1},answer:'reply',
    text:use.length?'':'This must not be asked for.',use,deltas:[],kept:false,usage,retryAfter:null,ms:400}))
  return built
}
const lookUp=id=>({name:'look_up',input:{kind:'tool',id}})

// One luma.ask. run() moves the clock until nothing runs any more, and press() answers one open card.
async function asked(built,{requester='app',modules}={}){
  const world=await createWorld({fixture:built,...modules && {modules}})
  const signal=new AbortController().signal
  const channel=channelOf(built,requester), owner=channelOf(built,'app')
  const by=of=>world.stamp(of).requester
  const {view}=world.parts.journal
  const started=await world.contract.start({channel,requester:by(channel),signal,input:{action:'luma.ask',
    input:{text:'Do it.'},key:'6b8f0d3c-1111-4222-8333-000000000003',separateFrom:null,wait:0,base:null,deadline:null,
    minted:false,review:false,tell:'client'}})
  const run=started.ids.run
  const pass=async()=>{
    for(let turn=0;turn<600;turn++){
      await new Promise(resolve=>setImmediate(resolve))
      await world.clock.advance(100)
    }
  }
  const press=async()=>{
    const [card]=view.waiting({run})
    await answered(world.clock,world.contract.answer({channel:owner,requester:by(owner),signal,
      input:{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]}}))
    await pass()
  }
  await pass()
  return {world,view,run,press,cards:()=>view.waiting({run}),
    states:()=>[view.run(run).state,view.steps(run).map(step=>[step.index,step.state])]}
}

// A tool use and not a hand_over, which ends its turn however it ends.
test('a launch that ends unknown ends its turn as unknown, with no further model call',async()=>{
  const {input}=forEngine('machine-run-lost-claim','app').request
  const built=scripted('machine-run-lost-claim',[[lookUp('tasks.run')],[{name:'tasks_run',input}]])
  // The reply to the launch is lost, and so is the one to the lookup that follows: nobody knows.
  built.faults.push({...built.faults[0],message:'lookup'})
  const turn=await asked(built)
  assert.deepEqual(turn.states(),['unknown',[[0,'unknown'],[1,'unknown']]])
  assert.equal(turn.world.report().modelCalls,2)
  await turn.world.close()
})

test('a step other than a dispatch that ends unknown ends its turn as unknown, with no further model call',async()=>{
  const chat=forEngine('greeting','app').rows.chats[0].id
  const built=scripted('greeting',[[lookUp('files.write')],
    [{name:'files_write',input:{chat,name:'synthetic.txt',content:'A synthetic line.'}}]])
  // The write is taken and nothing of it can be read back.
  const lost=({clock})=>{
    const real=products({clock})
    return {...real,change:(view,request)=>request.command.action==='files.write'?{ok:true,changes:[]}:real.change(view,request)}
  }
  const turn=await asked(built,{modules:{'tests/simulator/products.js':{products:lost}}})
  assert.deepEqual(turn.states(),['unknown',[[0,'unknown'],[1,'unknown']]])
  assert.equal(turn.world.report().modelCalls,2)
  await turn.world.close()
})

test('a draft whose commit ends unknown ends its turn, although the use answers done',async()=>{
  const change=forEngine('draft-edit-in-words','app').model[1].use[0].input
  const built=scripted('draft-edit-in-words',[[lookUp('notes.draft.change')],[{name:'notes_draft',input:change}]])
  // The draft is committed at once, and nothing of the commit can be read back.
  const lost=({clock})=>{
    const real=products({clock})
    const commit=(view,operation)=>view.operation(operation)?.action==='notes.save'
    return {...real,
      readBack:(view,request)=>commit(view,request.operation)?null:real.readBack(view,request),
      find:(view,operation)=>commit(view,operation)?null:real.find(view,operation)}
  }
  // The real turns part, with what each use answers noted.
  const said=[]
  const noted={createTurns:parts=>{
    const real=createTurns(parts)
    return {...real,run:(RUN,spec)=>real.run({...RUN,step:async request=>{
      const result=await RUN.step(request)
      said.push(result.state)
      return result
    }},spec)}
  }}
  const turn=await asked(built,{modules:{'tests/simulator/products.js':{products:lost},'hub/engine-turns.js':noted}})
  assert.deepEqual(said,['done'])
  assert.deepEqual(turn.states(),['unknown',[[0,'unknown'],[1,'done'],[2,'unknown']]])
  assert.equal(turn.world.report().modelCalls,2)
  await turn.world.close()
})

// The turns part with this in the place of run. A waiting use does not end the script, so the next one is asked.
const script=(said,uses)=>({'hub/engine-turns.js':{createTurns:parts=>({...createTurns(parts),run:async RUN=>{
  for(const [place,input] of uses.entries())
    said.push(await RUN.step({action:'tasks.run',input,callId:'use-1',place,review:true}))
  return {state:'waiting',code:null,reply:null,entries:[],changes:[]}
}})}})

for(const requester of ['app','agent'])
  test(`two equal uses that wait give one card and one launch (${requester})`,async()=>{
    const {input}=forEngine('machine-run-lost-claim',requester).request
    const built=scripted('machine-run-lost-claim',[],requester)
    built.faults.length=0
    const said=[]
    const turn=await asked(built,{requester,modules:script(said,[input,input])})
    // A connection's request waits for the owner to start it, before its driver runs.
    if(requester==='agent') await turn.press()
    assert.deepEqual(said.map(result=>[result.state,result.repeated!==null]),[['waiting',false],['waiting',true]])
    assert.equal(said[1].ids.operation,said[0].ids.operation)
    assert.equal(turn.cards().length,1)
    assert.equal(turn.view.run(turn.run).operations.length,2,"the turn's own and the task's")
    await turn.press()
    assert.equal(turn.world.report().launches,1)
    await turn.world.close()
  })
