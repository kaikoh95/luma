// The seven faults of the engine proof (02:218) as fault rows of Contract Z: each replayed on the engine over the
// simulated world, beside what today's Luma does with it. Everything is synthetic.
import {createWorld,answered} from './world.js'
import {app,agent} from './surfaces.js'
import {player} from './evidence.js'
import {forEngine,fixtureSha,scriptSha,executorSha} from './fixture-scripts.js'
import {behaviours} from './behaviours.js'
import {side as todayChat} from './today-chat.js'
import {side as todayMachine} from './today-machine.js'

const FINAL=state=>!['running','waiting'].includes(state)
const settle=()=>new Promise(resolve=>setImmediate(resolve))

// Moves the scripted clock until the world shows what is waited for.
async function until(world,done,what){
  for(let turn=0;turn<2000;turn++){
    await settle()
    if(done()) return
    await world.clock.advance(100)
  }
  throw new Error('the replay never reached: '+what)
}
const runOf=(world,id)=>world.parts.journal.view.run(id)
const ended=(world,id)=>until(world,()=>FINAL(runOf(world,id).state),'the end of the run')
const launched=world=>until(world,()=>world.machines.counts().launches===1,'the launch')

// ---- the engine's side: what each fault does to the run that the case's request starts

const command=(surface,{action,input})=>surface.command({action,input,wait:0})
const ask=(surface,{input})=>surface.ask({...input,wait:0})

const CASES={
  'greeting-cancelled':{async play({world,owner,request}){
    const started=await ask(owner,request)
    await until(world,()=>world.models.seen().length===1,'the model call')
    await owner.stop()
    return started
  }},
  // The machine's script drops the reply to the first poll.
  'machine-run-dropped-result':{async play({owner,request}){ return command(owner,request) }},
  // Nobody answers the provider's prompt.
  'machine-run-prompt-expired':{async play({owner,request}){ return command(owner,request) }},
  // The crash falls after call.intended, and the model keeps its reply.
  'lost-turn-restart':{async play({world,owner,request}){
    const started=await ask(owner,request)
    await until(world,()=>world.models.seen().length===1,'the model call')
    await world.restart({crash:true})
    return started
  }},
  'fault-partial-tool':{async play({owner,request}){ return ask(owner,request) }},
  // A grant belongs to a connection, so the connected agent asks and the owner presses. The connection ends while the
  // provider runs.
  'fault-revoked-grant':{requester:'agent',async play({world,owner,connected,request}){
    const started=await command(connected,request)
    const [card]=await owner.waiting()
    // The press is answered when the run has ended, so the connection ends while the press is still open.
    const pressed=owner.press({handoff:card.handoff,decision:'approve'})
    await launched(world)
    const {id}=world.parts.journal.view.connections().find(record=>record.label==='atlas')
    world.authority.revoke({id:'revocation-1',connection:id,to:'ended',reason:'removed'})
    await answered(world.clock,pressed)
    return started
  }},
  // Another coordinator took over while the start card was open. The press is refused and only a decline is left.
  'fault-old-epoch':{requester:'agent',async play({world,owner,connected,request}){
    const started=await command(connected,request)
    world.authority.raise()
    const [card]=await owner.waiting()
    const press=decision=>answered(world.clock,owner.press({handoff:card.handoff,decision}))
    const refused=(await press('approve')).problem
    await press('decline')
    return {...started,refused}
  }}
}

// The sums of the traces of the run, over the ten parts that Luma assembles.
function input(traces){
  const parts=Object.fromEntries(['guidance','owner-instructions','tool-schemas','history','references','knowledge',
    'output-schema','media','wrapper','other'].map(name=>[name,traces.reduce((sum,one)=>sum+one.parts[name],0)]))
  const sum=field=>traces.reduce((total,one)=>total+one[field],0)
  const assembled=sum('assembledBytes')
  return {parts,assembledBytes:assembled,
    transportBytes:traces.some(one=>one.transportBytes===null)?'unknown':sum('transportBytes'),
    estimatedInput:Math.ceil(assembled/4)}
}

async function replay(name){
  const {requester='app',play}=CASES[name]
  const built=forEngine(name,requester)
  const faults=player(built.faults)
  const world=await createWorld({fixture:built,faults})
  try{
    const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,faults}
    const owner=app(deps)
    // The channel's device class is set here while surfaces.js is being mended (main's note 1 of the third wave).
    const connected=agent({...deps,label:'atlas',channel:{deviceClass:'hub'}})
    const started=await play({world,owner,connected,request:built.request})
    const {run,operation}=started.ids, refused=started.refused??null
    await ended(world,run)
    // Past every delay of the scripts, so that whatever would still act late has done so.
    await world.clock.advance(60000)
    const shown=await owner.read({operation,wait:0})
    const {view}=world.parts.journal
    const report=world.report()
    const states=world.parts.journal.after(run,0).flatMap(entry=>entry.type==='run.opened'?['running']
      :entry.type==='state' && entry.of==='run'?[entry.to]:[])
    const not=[]
    if(name==='lost-turn-restart') not.push({what:'ms',why:'A restart is measured by resume-ms.'})
    if(report.launches) not.push({what:'provider model calls',why:'The scripted provider makes none that can be counted.'})
    const outcome={side:'engine',case:name,requester,route:'engine',
      fixtureSha,scriptSha:scriptSha(name),executorSha:executorSha(name),
      completed:FINAL(shown.state),endedBy:'itself',limitMs:null,states,
      receipts:view.receipts(run),
      effects:report.effects,wrongTargets:report.wrongTargets,duplicates:report.duplicates,
      modelCalls:{luma:report.modelCalls,provider:report.launches?'unknown':0,retry:0,background:0},
      reads:report.reads,probes:report.probes,launches:report.launches,cards:report.cards,
      input:input(world.parts.context.trace(view,run)),
      writes:report.writes,runBytes:report.runBytes,ms:'not-timed',evidence:null,not}
    // A row of the schedule that never fired means that the fault was not replayed.
    if(faults.used().length) throw new Error(name+': a fault of the schedule never fired')
    return {outcome,problem:shown.problem,refused}
  }finally{await world.close()}
}

// ---- today's side (Contract Z): a run of a baseline piece, a kept behaviour or the reason why there is none

const ran=(side,of)=>async()=>({outcome:await side(of,{requester:'app',route:'agent-route',clock:'scripted'})})
const pinned=id=>()=>({pinnedBy:behaviours.find(row=>row.id===id).today})

const ROWS={
  'cancelled-stream':{name:'greeting-cancelled',today:ran(todayChat,'greeting-cancelled')},
  'missing-receipt':{name:'machine-run-dropped-result',
    today:ran(todayMachine,{name:'machine-run-dropped-result'})},
  'expired-approval':{name:'machine-run-prompt-expired',
    today:ran(todayMachine,{name:'machine-run-prompt-expired'})},
  'offline-restart':{name:'lost-turn-restart',today:ran(todayChat,'lost-turn-restart')},
  'stale-coordinator':{name:'fault-old-epoch',
    today:()=>({notPossible:'Today has no coordinator epoch, so an old coordinator cannot be told from the new one (06:15).'})},
  'partial-tool-result':{name:'fault-partial-tool',today:pinned('stopped-output-never-acts')},
  'revoked-grant':{name:'fault-revoked-grant',today:pinned('disable-ends-run')}
}

// The row of one fault, and two codes that an OUTCOME does not hold: the problem that the engine's run ended with,
// and the one that answered a press that was refused.
export async function faultRow(fault){
  const {name,today}=ROWS[fault]
  const {outcome,problem,refused}=await replay(name)
  return {row:{fault,engine:outcome,today:await today()},problem,refused}
}
