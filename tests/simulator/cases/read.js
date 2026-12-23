// The two reading cases of step 2 through the engine (Contract Z): the same greeting and the diagram read, each with its
// variants, from the app, the portal and an agent with no screen. side() runs one of them over createWorld and the real
// parts and says what happened as an OUTCOME. All of it is synthetic.
import {answered,createWorld} from '../world.js'
import {agent,app,portal} from '../surfaces.js'
import {realClock} from '../clock.js'
import {executorSha,fixtureSha,forEngine,scriptSha} from '../fixture-scripts.js'
import {limits} from '../../../hub/engine-contract.js'

const PARTS=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media',
  'wrapper','other']
// The branch that the person who is asked picks: the one in the Delivery diagram.
const CHOICE='d_qa_release'
// A blocked run can be taken up again, so it has not ended by itself.
const FINAL=state=>!['running','waiting','blocked'].includes(state)
const settle=()=>new Promise(resolve=>setImmediate(resolve))

// ---- the factors of the greeting and of the drawing, each changed by itself. They are options and no case names.
const VARY={
  'universes-empty':built=>{ built.rows.universes=[] },
  'grant-minimal':built=>{
    for(const record of built.connections) record.scopes=record.scopes.filter(held=>['status','ask'].includes(held.scope))
  },
  drawn:built=>{
    const held=built.rows.notes.find(row=>row.id===built.request.input.note)
    const [delivery]=held.body.diagrams
    delivery.layout=Object.fromEntries(delivery.nodes.map((node,i)=>[node.id,{x:900-i*300,y:i*70}]))
    delivery.lines=[{from:'d_build',to:'d_release',line:'dotted'}]
  },
  // The provider asks for a wait of more than two minutes, so the turn ends blocked.
  'rate-limited':built=>{ built.model=built.model.map(line=>({...line,answer:'refused',usage:null,retryAfter:200000})) },
  // These two run turns before the measured one, and the model answers each of those as it answers the measured one.
  warm:built=>earlier(built,'warm'),'history-long':built=>earlier(built,'history-long')
}
const EARLIER={warm:1,'history-long':6}
function earlier(built,vary){
  const [line]=built.model
  for(let turn=1;turn<=EARLIER[vary];turn++) built.model.push({...line,for:{...line.for,nth:turn+1}})
}

// ---- the steps of the cases

// The owner's side of a wait: the start card is approved and a choice is taken. A requester with no screen is answered
// by its owner in the app, but for the choice of its own typed command, which it takes itself.
async function finish(surface,world,result,{typed,seen}){
  const presser=surface.ownerPress??surface
  let now=result
  for(let turn=0;turn<6 && now.state==='waiting';turn++){
    const {handoff}=now.waiting, {operation}=now.ids
    let reply
    // A choice of its own typed arguments is an ambiguity. One inside a turn is a question for the owner.
    if(['ambiguity','question'].includes(now.waiting.for)){
      seen.asked??=now
      seen.candidates??=now.data.filter(item=>item.source)
      reply=typed && surface.ownerPress?surface.choose({operation,handoff,choice:CHOICE})
        :presser.choose({handoff,choice:CHOICE})
    }else reply=presser.press({handoff,decision:'approve'})
    await answered(world.clock,reply)
    now=await answered(world.clock,surface.read({operation,wait:0,includeText:true}))
  }
  return now
}

const greet=({localOnly}={})=>async(surface,world,{chat,seen})=>
  finish(surface,world,await answered(world.clock,surface.ask({text:'hello',chat,localOnly})),{seen})

// Stopped while the model has the turn: the press of a requester with no screen is not awaited before the stop.
async function cancel(surface,world,{seen}){
  const asked=await answered(world.clock,surface.ask({text:'hello',wait:0}))
  const press=asked.state==='waiting'
    ?surface.ownerPress.press({handoff:asked.waiting.handoff,decision:'approve'}):null
  for(let moved=0;!world.report().modelCalls;moved++){
    if(moved>100) throw new Error('the model was not called')
    await settle()
    // the scripted clock is moved, and on the real one the same time passes
    await (world.clock.advance?world.clock.advance(10):world.clock.sleep(10))
  }
  await answered(world.clock,surface.stop({operation:asked.ids.operation}))
  if(press) await answered(world.clock,press)
  return answered(world.clock,surface.read({operation:asked.ids.operation,wait:0,includeText:true}))
}

const diagramRead=async(surface,world,{request,seen})=>
  finish(surface,world,await answered(world.clock,surface.command({action:request.action,input:request.input})),
    {typed:true,seen})

const inWords=async(surface,world,{request,seen})=>
  finish(surface,world,await answered(world.clock,surface.ask({text:request.input.text})),{seen})

// ---- the cases

// What today does with the same words, and what it has no way to do.
const GREETING={possible:['greeting by direct Chat','greeting by the agent route'],
  notPossible:['a receipt for a turn','a count of the reads']}
const DIAGRAM={possible:['a chat turn whose prompt names the entry, the note and the workflow'],
  notPossible:['the chain from a Universe entry to a note diagram to a workflow','a source revision with an answer',
    'a receipt for a turn','a count of the reads']}

const made=(name,steps,expect,today)=>Object.freeze({name,fixtureSha,steps,expect,today})

export const cases=Object.freeze([
  made('greeting',greet(),{state:'done',modelCalls:1,reads:0,probes:0},GREETING),
  made('greeting-guidance',greet(),{state:'done',modelCalls:1,reads:0,probes:0},GREETING),
  made('greeting-local-only',greet({localOnly:true}),{state:'done',modelCalls:1,reads:0,probes:0},
    {...GREETING,notPossible:[...GREETING.notPossible,'a turn that stays on local models']}),
  made('greeting-cancelled',cancel,{state:'stopped',modelCalls:1,reads:0,probes:0},GREETING),
  made('diagram-read',diagramRead,{state:'done',modelCalls:0},DIAGRAM),
  made('diagram-read-two-fit',diagramRead,{state:'done',modelCalls:0,asks:true},DIAGRAM),
  made('diagram-read-in-words',inWords,{state:'done',modelCalls:4},DIAGRAM),
  made('diagram-read-two-fit-in-words',inWords,{state:'done',modelCalls:3,asks:true},DIAGRAM)
])

// ---- one run of a case

function surfaces(requester,world){
  const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock}
  if(requester==='app') return app(deps)
  if(requester==='portal') return portal(deps)
  const {codec,launcher,channel}=world.parts
  return agent({...deps,label:'atlas',door:'local',ownerPress:app(deps)},{codec,launcher,channel})
}

// The entries of the store, oldest first.
const journalled=world=>world.store.bytes().toString().split('\n').filter(Boolean)
  .flatMap(line=>JSON.parse(line).entries)

function statesOf(entries,run,result){
  if(run===null) return [result.state]
  return ['running',...entries.filter(entry=>entry.run===run && entry.type==='state' && entry.of==='run')
    .map(entry=>entry.to)]
}

// What was assembled for the calls of the run. A run with no call has nothing.
function inputOf(world,run){
  const traces=run===null?[]:world.parts.context.trace(world.parts.journal.view,run)
  const sum=of=>traces.reduce((total,trace)=>total+(of(trace)??0),0)
  return {parts:Object.fromEntries(PARTS.map(name=>[name,sum(trace=>trace.parts[name])])),
    assembledBytes:sum(trace=>trace.assembledBytes),transportBytes:sum(trace=>trace.transportBytes),
    estimatedInput:sum(trace=>trace.estimatedInput)}
}

// From the first message to the last record of the run, without the time in which it waited for a person.
function timesOf(entries,run,from,to){
  const mine=entries.filter(entry=>entry.run===run && run!==null)
  const raised=new Map(mine.filter(entry=>entry.type==='handoff.raised').map(entry=>[entry.handoff,entry.at]))
  const person=mine.filter(entry=>entry.type==='handoff.answered')
    .reduce((sum,entry)=>sum+entry.at-raised.get(entry.handoff),0)
  const intended=new Map(mine.filter(entry=>entry.type==='call.intended').map(entry=>[entry.call,entry.at]))
  const model=mine.filter(entry=>entry.type==='call.settled')
    .reduce((sum,entry)=>sum+entry.at-intended.get(entry.call),0)
  const total=(mine.length?mine.at(-1).at:to)-from-person
  return {total,model,added:total-model}
}

const less=(after,before)=>Object.fromEntries(Object.entries(after).map(([name,value])=>
  [name,typeof value==='object'?less(value,before[name]):value-before[name]]))

export async function side(of,{requester='app',route='engine',clock='scripted',vary=null,store,seen=[]}={}){
  const name=typeof of==='string'?of:of.name, held=cases.find(one=>one.name===name)
  if(!held) throw new RangeError('The reading cases have no case '+name+'.')
  if(route!=='engine') throw new RangeError("The engine's side has the route engine alone.")
  if(vary!==null && !Object.hasOwn(VARY,vary)) throw new RangeError('No factor is called '+vary+'.')
  const built=structuredClone(forEngine(name,requester))
  if(vary) VARY[vary](built)
  // a store that is handed in takes the place of the world's own, with its flush time
  const world=await createWorld({fixture:built,store,...clock==='real'?{clock:realClock()}:{}})
  try{
    const surface=surfaces(requester,world)
    let chat
    for(let turn=0;turn<(EARLIER[vary]??0);turn++){
      const earlier=await greet()(surface,world,{chat,seen:{}})
      // the long history is one chat, the warm start is another chat before this one
      if(vary==='history-long') chat=earlier.ids.chat
    }
    const before=world.report(), from=world.clock.now()
    const context={chat,request:built.request,seen:{}}
    const result=await held.steps(surface,world,context)
    const entries=journalled(world), {view}=world.parts.journal
    const run=result.ids.run, counted=less(world.report(),before)
    const receipts=run===null?[view.receipt(result.ids.receipt)].filter(Boolean):view.receipts(run)
    const [read]=receipts.filter(receipt=>receipt.action==='diagrams.query')
    const completed=FINAL(result.state)
    seen.push({...context.seen,result,modelHas:word=>world.models.has(word)})
    return {side:'engine',case:name,requester,route,fixtureSha,scriptSha:scriptSha(name),executorSha:executorSha(name),
      completed,endedBy:completed?'itself':'simulator',limitMs:completed?null:limits.dispatch.wallMs,
      states:statesOf(entries,run,result),receipts,
      effects:counted.effects,wrongTargets:counted.wrongTargets,duplicates:counted.duplicates,
      modelCalls:{luma:counted.modelCalls,provider:0,retry:0,background:0},
      reads:counted.reads,probes:counted.probes,launches:counted.launches,cards:counted.cards,
      input:inputOf(world,run),writes:counted.writes,runBytes:counted.runBytes,
      ms:clock==='real'?timesOf(entries,run,from,world.clock.now()):'not-timed',
      evidence:read?.evidence?{revision:read.revision,sha:read.evidence.sha}:null,
      not:[]}
  }finally{ await world.close() }
}

