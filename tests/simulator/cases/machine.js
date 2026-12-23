// The provider machine run on the engine's side (Contract Z): one script of steps for each name, driven through a
// surface of Contract V, and the outcome that the journal and the fake provider's own counts give.
import {answered,createWorld} from '../world.js'
import {app,portal,agent} from '../surfaces.js'
import {executorSha,fixtureSha,forEngine,scriptSha} from '../fixture-scripts.js'
import {fixture} from '../fixture.js'
import {createCodec} from '../../../hub/connector-mcp.js'
import * as launcher from '../../../hub/luma-mcp.js'
import * as channel from '../../../hub/connector-channel.js'

const HOUR=3600000
// Rounds after which a run is taken to be standing still, and the simulator stops waiting.
const ROUNDS=200
const OPEN=['running','waiting']
const PARTS=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media',
  'wrapper','other']

// What the owner says to a card, unless the case says otherwise.
const yes=card=>card.class==='save'?{decision:'save'}
  :card.class==='question'?{decision:'answer',text:'Go on.'}
  :card.class==='provider-prompt'?{decision:'answer',choice:'allow'}
  :{decision:'approve'}

const settle=()=>new Promise(resolve=>setImmediate(resolve))

// Answers each card that opens and moves the clock, until the operation is over and no card of it is open.
// An answer of null leaves the card to expire.
async function drive({world,surface,presser,operation,cards},{say=yes,beat=500}={}){
  const seen=new Set()
  let now
  for(let round=0;round<ROUNDS;round++){
    const open=await presser.waiting()
    const fresh=open.find(card=>!seen.has(card.handoff))
    if(fresh){
      seen.add(fresh.handoff)
      cards.push(fresh)
      const answer=say(fresh)
      if(answer) await answered(world.clock,presser.press({handoff:fresh.handoff,...answer}))
      continue
    }
    now=await surface.read({operation,wait:0})
    if(!OPEN.includes(now.state) && !open.length) return now
    await settle()
    await world.clock.advance(beat)
  }
  return now
}

async function begin({world,surface,requester},action,input){
  // A connection is shown its card anyway. The owner asks to look first.
  const result=await answered(world.clock,surface.command({action,input,
    review:requester==='agent'?undefined:true,wait:0}))
  if(!result.ids?.operation) throw new Error(`${action} did not start: ${JSON.stringify(result.problem??result)}`)
  return result
}

// The steps that the one-run cases share: start it, then answer the cards as the case says.
const simple=(options={})=>async(surface,world,context)=>{
  const {request}=context
  const started=await begin(context,request.action,request.input)
  const result=await drive({...context,operation:started.ids.operation},options)
  return {started:request.input,result}
}

const decline=card=>card.class==='provider-prompt'?{decision:'decline'}:yes(card)

const STEPS={
  'machine-run':simple(),
  'machine-run-denied':simple({say:card=>card.class==='start'?{decision:'decline'}:yes(card)}),
  'machine-run-prompt-denied':simple({say:decline}),
  'machine-run-prompt-expired':simple({say:card=>card.class==='provider-prompt'?null:yes(card)}),
  'machine-run-card-expired':simple({say:()=>null,beat:HOUR}),
  'machine-run-lost-claim':simple(),
  'machine-run-dropped-result':simple(),
  'machine-run-bridge-draft':simple(),

  // The first attempt ends withdrawn. Only the owner's continue starts another, and a connection gets a new card.
  async 'machine-run-lost-packet'(surface,world,context){
    const {request,presser,cards}=context
    const operation=(await begin(context,request.action,request.input)).ids.operation
    const first=await drive({...context,operation})
    const before={state:first.state,problem:first.problem,launches:world.machines.counts().launches}
    await answered(world.clock,presser.continue({operation}))
    const result=await drive({...context,operation,cards})
    return {started:request.input,before,result}
  },

  // The coordinator restarts while the provider is at work. The press that was open is lost with the old engine.
  async 'machine-run-restart'(surface,world,context){
    const {request,presser,cards}=context
    const operation=(await begin(context,request.action,request.input)).ids.operation
    const [card]=await presser.waiting()
    cards.push(card)
    const pressed=presser.press({handoff:card.handoff,decision:'approve'})
    for(let i=0;i<ROUNDS && !world.machines.counts().launches;i++){
      await settle()
      await world.clock.advance(100)
    }
    await world.restart({crash:true})
    await pressed
    const result=await drive({...context,operation})
    return {started:request.input,result}
  },

  // Reached from the Universe entry that points to it: what the entry names is what is started.
  async 'machine-run-workflow'(surface,world,context){
    const [universe]=fixture.rows.universes
    const read=await answered(world.clock,surface.command({action:'universe.read',
      input:{universe:universe.id,entry:universe.body.entries[0]},wait:0}))
    const entry=read.data.find(item=>item.kind==='universe-entry')?.value
    const source=entry?.sources.find(one=>one.kind==='automation')
    if(!source) throw new Error('the entry names no workflow: '+JSON.stringify(read))
    const input={automation:source.id,revision:source.revision,input:[]}
    const operation=(await begin(context,context.request.action,input)).ids.operation
    const result=await drive({...context,operation})
    return {entry,started:input,result}
  }
}

const expect=(state,launches,extra={})=>({state,launches,...extra})
const EXPECT={
  'machine-run':expect('reported',1),
  'machine-run-denied':expect('denied',0),
  'machine-run-prompt-denied':expect('blocked',1),
  'machine-run-prompt-expired':expect('blocked',1),
  'machine-run-card-expired':expect('blocked',0),
  'machine-run-lost-claim':expect('reported',1),
  'machine-run-lost-packet':expect('reported',1),
  'machine-run-dropped-result':expect('reported',1),
  'machine-run-restart':expect('reported',1),
  'machine-run-bridge-draft':expect('reported',1),
  'machine-run-workflow':expect('reported',2)
}

export const cases=Object.keys(EXPECT).map(name=>Object.freeze({name,fixtureSha,steps:STEPS[name],expect:EXPECT[name],
  today:{possible:['app','portal'],notPossible:['agent']}}))

// The world and the surface of one case. keeps:false makes the machine forget the report it had. store is a ready
// simulated store in place of the world's own.
export async function play(one,{requester='app',keeps=true,store}={}){
  const given=forEngine(one.name,requester)
  if(!keeps) for(const line of given.provider) line.keeps=false
  const world=await createWorld({fixture:given,store})
  try{
    const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,
      faults:given.faults}
    const presser=requester==='portal'?portal(deps):app(deps)
    const surface=requester==='agent'
      // until the mended surface is merged, the local door is stamped only for a hub
      ?agent({...deps,ownerPress:presser,label:fixture.connections[0].label,channel:{deviceClass:'hub'}},{codec:createCodec,launcher,channel})
      :presser
    const cards=[]
    const context={world,surface,presser,requester,cards,request:given.request}
    const made=await one.steps(surface,world,context)
    const receipts=[]
    for(const line of world.store.bytes().toString().split('\n').filter(Boolean))
      for(const entry of JSON.parse(line).entries) if(entry.receipt) receipts.push(entry.receipt)
    return {world,cards,receipts,...made}
  }catch(error){
    await world.close()
    throw error
  }
}

// The states of the run that was asked for, in their order. A run is running when it is opened.
function statesOf(world,run){
  const states=['running']
  for(const line of world.store.bytes().toString().split('\n').filter(Boolean))
    for(const entry of JSON.parse(line).entries)
      if(entry.type==='state' && entry.of==='run' && entry.run===run) states.push(entry.to)
  return states
}

function inputOf(world,run){
  const parts=Object.fromEntries(PARTS.map(name=>[name,0]))
  let assembled=0, transport=0
  for(const trace of world.parts.context.trace(world.parts.journal.view,run)){
    for(const name of PARTS) parts[name]+=trace.parts[name]
    assembled+=trace.assembledBytes
    transport+=trace.transportBytes??0
  }
  return {parts,assembledBytes:assembled,transportBytes:transport,estimatedInput:Math.ceil(assembled/4)}
}

export async function side(value,{requester='app',route='engine',clock='scripted',store}={}){
  if(route!=='engine' || clock!=='scripted') throw new RangeError('This side takes the engine on the scripted clock.')
  const played=await play(value,{requester,store})
  const {world,result,receipts}=played
  try{
    const run=result.ids.run
    const states=statesOf(world,run)
    const {reads,probes,launches,cards,effects,duplicates,wrongTargets,writes,runBytes}=world.report()
    const last=receipts.findLast(receipt=>receipt.evidence)
    // A blocked run can be taken up again, so it has ended by itself only where the case ends there.
    const completed=!OPEN.includes(result.state) && (result.state!=='blocked' || value.expect.state==='blocked')
    return {side:'engine',case:value.name,requester,route,fixtureSha,scriptSha:scriptSha(value.name),
      executorSha:executorSha(value.name),completed,endedBy:completed?'itself':'simulator',limitMs:null,states,receipts,effects,wrongTargets,
      duplicates,modelCalls:{luma:world.report().modelCalls,provider:'unknown',retry:0,background:0},reads,probes,
      launches,cards,input:inputOf(world,run),writes,runBytes,ms:'not-timed',
      evidence:last?{revision:last.revision,sha:last.evidence.sha}:null,
      not:[{what:'provider model calls',why:'The scripted provider makes none that can be counted.'}]}
  }finally{
    await world.close()
  }
}
